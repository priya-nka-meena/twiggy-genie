import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import type { Pool } from 'pg';
import { createApp } from '../src/app.js';
import { loadEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { createPool } from '../src/db/pool.js';
import { hashToken } from '../src/modules/auth/crypto.js';

const env = loadEnv();
const testDbUrl = env.TEST_DATABASE_URL ?? env.DATABASE_URL;

describe.skipIf(!testDbUrl)('auth, profile, addresses & eval token integration', () => {
  let pool: Pool;
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    pool = createPool(testDbUrl!);
    await runMigrations(pool);
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [createdUserIds]);
    }
    await pool.end();
  });

  it('supports signup, Argon2id + SHA-256 storage, login, and duplicate email rejection', async () => {
    const app = createApp(pool);
    const email = `priya-${Date.now()}@example.com`;

    const signupRes = await request(app).post('/api/auth/signup').send({
      email,
      password: 'StrongPassword123!',
      full_name: 'Priya Sharma',
      diet: 'veg',
      allergens: ['peanut'],
      default_city: 'Bengaluru',
      default_budget_paise: 30000
    });

    expect(signupRes.status).toBe(201);
    expect(signupRes.body.token).toBeTypeOf('string');
    expect(signupRes.body.user.email).toBe(email.toLowerCase());
    expect(signupRes.body.user.password_hash).toBeUndefined();
    expect(signupRes.body.token_hash).toBeUndefined();
    expect(signupRes.body.profile.diet).toBe('veg');
    expect(signupRes.body.profile.allergens).toEqual(['peanut']);

    const userId = signupRes.body.user.id as string;
    createdUserIds.push(userId);

    // Verify Argon2id password hash & SHA-256 token hash in PostgreSQL
    const dbUser = await pool.query<{ password_hash: string }>(
      'SELECT password_hash FROM users WHERE id = $1',
      [userId]
    );
    expect(dbUser.rows[0]?.password_hash.startsWith('$argon2id$')).toBe(true);

    const dbToken = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM auth_tokens WHERE user_id = $1',
      [userId]
    );
    expect(dbToken.rows[0]?.token_hash).toBe(hashToken(signupRes.body.token as string));

    // Duplicate email (case-insensitive)
    const dupRes = await request(app).post('/api/auth/signup').send({
      email: email.toUpperCase(),
      password: 'StrongPassword123!',
      full_name: 'Priya Duplicate'
    });
    expect(dupRes.status).toBe(409);

    // Invalid password login
    const badLogin = await request(app).post('/api/auth/login').send({
      email,
      password: 'WrongPassword!'
    });
    expect(badLogin.status).toBe(401);

    // Valid login
    const goodLogin = await request(app).post('/api/auth/login').send({
      email,
      password: 'StrongPassword123!'
    });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.body.token).toBeTypeOf('string');
    expect(goodLogin.body.user.password_hash).toBeUndefined();
  });

  it('rejects missing, invalid, and expired bearer tokens', async () => {
    const app = createApp(pool);

    expect((await request(app).get('/api/profile')).status).toBe(401);
    expect(
      (await request(app).get('/api/profile').set('Authorization', 'Bearer not-a-real-token'))
        .status
    ).toBe(401);

    // Create a user, then expire their token in PostgreSQL
    const signupRes = await request(app).post('/api/auth/signup').send({
      email: `expired-${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'Expired Token User'
    });
    expect(signupRes.status).toBe(201);
    createdUserIds.push(signupRes.body.user.id as string);

    const tokenHash = hashToken(signupRes.body.token as string);
    await pool.query(
      `UPDATE auth_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE token_hash = $1`,
      [tokenHash]
    );

    const expiredRes = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${signupRes.body.token as string}`);
    expect(expiredRes.status).toBe(401);
  });

  it('supports profile retrieval/update and enforces cross-user isolation on profiles and addresses', async () => {
    const app = createApp(pool);

    const userARes = await request(app).post('/api/auth/signup').send({
      email: `usera-${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'User A',
      diet: 'jain'
    });
    const userBRes = await request(app).post('/api/auth/signup').send({
      email: `userb-${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      full_name: 'User B',
      diet: 'nonveg'
    });
    createdUserIds.push(userARes.body.user.id as string, userBRes.body.user.id as string);

    const tokenA = userARes.body.token as string;
    const tokenB = userBRes.body.token as string;

    // Profile retrieval & update for User A
    const getProfileA = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(getProfileA.status).toBe(200);
    expect(getProfileA.body.profile.diet).toBe('jain');

    const updateProfileA = await request(app)
      .put('/api/profile')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        full_name: 'User A Updated',
        allergens: ['dairy', 'peanut'],
        default_city: 'Mumbai',
        default_budget_paise: 45000,
        max_spice_level: 2
      });
    expect(updateProfileA.status).toBe(200);
    expect(updateProfileA.body.user.full_name).toBe('User A Updated');
    expect(updateProfileA.body.profile.allergens).toEqual(['dairy', 'peanut']);
    expect(updateProfileA.body.profile.default_city).toBe('Mumbai');
    expect(updateProfileA.body.profile.default_budget_paise).toBe(45000);

    // User B profile remains untouched
    const getProfileB = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(getProfileB.status).toBe(200);
    expect(getProfileB.body.user.id).toBe(userBRes.body.user.id);
    expect(getProfileB.body.profile.diet).toBe('nonveg');

    // User B creates two addresses and switches default
    const addrB1 = await request(app)
      .post('/api/addresses')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        label: 'Home',
        address_line: '12 MG Road',
        city: 'Bengaluru',
        lat: 12.9716,
        lng: 77.5946
      });
    expect(addrB1.status).toBe(201);
    expect(addrB1.body.address.is_default).toBe(true);

    const addrB2 = await request(app)
      .post('/api/addresses')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        label: 'Work',
        address_line: '99 Indiranagar',
        city: 'Bengaluru',
        lat: 12.9784,
        lng: 77.6408,
        is_default: true
      });
    expect(addrB2.status).toBe(201);
    expect(addrB2.body.address.is_default).toBe(true);

    const listB = await request(app)
      .get('/api/addresses')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.addresses).toHaveLength(2);
    const defaultsB = listB.body.addresses.filter((a: { is_default: boolean }) => a.is_default);
    expect(defaultsB).toHaveLength(1);
    expect(defaultsB[0].id).toBe(addrB2.body.address.id);

    // User A cannot access, modify, or delete User B's address
    const addrBId = addrB2.body.address.id as string;
    expect(
      (
        await request(app)
          .get(`/api/addresses/${addrBId}`)
          .set('Authorization', `Bearer ${tokenA}`)
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .patch(`/api/addresses/${addrBId}`)
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ label: 'Hacked' })
      ).status
    ).toBe(404);
    expect(
      (
        await request(app)
          .delete(`/api/addresses/${addrBId}`)
          .set('Authorization', `Bearer ${tokenA}`)
      ).status
    ).toBe(404);
  });

  it('issues evaluation tokens with diet, allergens, city, and budget and authenticates /api/profile', async () => {
    const app = createApp(pool);

    const evalRes = await request(app).post('/api/eval/token').send({
      diet: 'eggetarian',
      allergens: ['shellfish', 'peanut'],
      city: 'Chennai',
      budget_inr: 350
    });

    expect(evalRes.status).toBe(201);
    expect(evalRes.body.token_kind).toBe('eval');
    expect(evalRes.body.token).toBeTypeOf('string');
    expect(evalRes.body.profile.diet).toBe('eggetarian');
    expect(evalRes.body.profile.allergens).toEqual(['shellfish', 'peanut']);
    expect(evalRes.body.profile.default_city).toBe('Chennai');
    expect(evalRes.body.profile.default_budget_paise).toBe(35000);

    createdUserIds.push(evalRes.body.user.id as string);

    const profileRes = await request(app)
      .get('/api/profile')
      .set('Authorization', `Bearer ${evalRes.body.token as string}`);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.profile.diet).toBe('eggetarian');
    expect(profileRes.body.profile.allergens).toEqual(['shellfish', 'peanut']);
    expect(profileRes.body.profile.default_city).toBe('Chennai');
    expect(profileRes.body.profile.default_budget_paise).toBe(35000);
  });
});
