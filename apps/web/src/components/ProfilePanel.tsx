'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ApiError,
  createAddress,
  getDeliveryLocation,
  getProfile,
  listAddresses,
  updateAddress,
  updateProfile,
  type AddressInput,
  type Allergen,
  type DeliveryLocation,
  type DietType,
  type ProfileBundle,
  type ProfileUpdateInput,
  type UserAddress
} from '../lib/api';
import { useAuth } from '../lib/auth';

const SUPPORTED_CITY_OPTIONS: readonly string[] = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Chennai',
  'Pune'
];

interface AddressFormState {
  label: string;
  address_line: string;
  city: string;
}

const EMPTY_ADDRESS_FORM: AddressFormState = {
  label: '',
  address_line: '',
  city: ''
};

const DIET_OPTIONS: readonly { value: DietType; label: string }[] = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-vegetarian' },
  { value: 'jain', label: 'Jain' }
];

const ALLERGEN_OPTIONS: readonly { value: Allergen; label: string }[] = [
  { value: 'dairy', label: 'Dairy' },
  { value: 'egg', label: 'Egg' },
  { value: 'gluten', label: 'Gluten' },
  { value: 'peanut', label: 'Peanut' },
  { value: 'shellfish', label: 'Shellfish' },
  { value: 'soy', label: 'Soy' },
  { value: 'tree_nut', label: 'Tree nut' }
];

type AllergenMode = 'unset' | 'none' | 'custom';

interface PreferenceDraft {
  diet: DietType | null;
  allergenMode: AllergenMode;
  allergens: Allergen[];
  budgetInr: string;
  maxSpice: number | null;
}

function emptyPreferenceDraft(): PreferenceDraft {
  return { diet: null, allergenMode: 'unset', allergens: [], budgetInr: '', maxSpice: null };
}

function preferenceDraftFromProfile(profile: ProfileBundle['profile']): PreferenceDraft {
  const allergens = profile.allergens;
  return {
    diet: profile.diet,
    allergenMode: allergens === null ? 'unset' : allergens.length === 0 ? 'none' : 'custom',
    allergens: allergens ?? [],
    budgetInr: profile.default_budget_paise === null ? '' : String(profile.default_budget_paise / 100),
    maxSpice: profile.max_spice_level
  };
}

function inrToPaise(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const amount = Number(trimmed);
  if (!Number.isFinite(amount) || amount <= 0) {
    return null;
  }
  const paise = Math.round(amount * 100);
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    return error.message;
  }
  return fallback;
}

function sourceLabel(source: DeliveryLocation['source']): string {
  if (source === 'default_address') {
    return 'default address';
  }
  if (source === 'profile_city') {
    return 'profile city';
  }
  return 'saved location';
}

function formatBudget(paise: number | null): string {
  if (paise === null) {
    return 'Not set';
  }
  return `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
}

interface ProfilePanelProps {
  open: boolean;
  onClose: () => void;
}

export function ProfilePanel({ open, onClose }: ProfilePanelProps) {
  const { token, logout } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [profile, setProfile] = useState<ProfileBundle | null>(null);
  const [addresses, setAddresses] = useState<UserAddress[]>([]);
  const [delivery, setDelivery] = useState<DeliveryLocation | null>(null);
  const [cityDraft, setCityDraft] = useState('');
  const [savingCity, setSavingCity] = useState(false);
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addressForm, setAddressForm] = useState<AddressFormState>(EMPTY_ADDRESS_FORM);
  const [savingAddress, setSavingAddress] = useState(false);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [defaultActionId, setDefaultActionId] = useState<string | null>(null);
  const [editingPreferences, setEditingPreferences] = useState(false);
  const [preferenceDraft, setPreferenceDraft] = useState<PreferenceDraft>(emptyPreferenceDraft);
  const [savingPreferences, setSavingPreferences] = useState(false);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) {
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [profileResult, addressesResult, locationResult] = await Promise.all([
        getProfile(token),
        listAddresses(token),
        getDeliveryLocation(token)
      ]);
      setProfile(profileResult);
      setAddresses(addressesResult.addresses);
      setDelivery(locationResult.location);
      setCityDraft(profileResult.profile.default_city ?? '');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setError(errorMessage(err, 'Please try again.'));
    } finally {
      setLoading(false);
    }
  }, [token, logout]);

  useEffect(() => {
    if (!open || !token) {
      return;
    }
    const id = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(id);
  }, [open, token, load]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const saveCity = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || savingCity) {
      return;
    }
    setSavingCity(true);
    setError(null);
    setNotice(null);
    try {
      await updateProfile(token, { default_city: cityDraft ? cityDraft : null });
      setNotice('Profile city saved.');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setError(errorMessage(err, 'Please try again.'));
    } finally {
      setSavingCity(false);
    }
  };

  const startEditPreferences = () => {
    if (!profile) {
      return;
    }
    setPreferenceDraft(preferenceDraftFromProfile(profile.profile));
    setPreferenceError(null);
    setEditingPreferences(true);
  };

  const cancelPreferences = () => {
    setEditingPreferences(false);
    setPreferenceDraft(emptyPreferenceDraft());
    setPreferenceError(null);
  };

  const setAllergenMode = (mode: AllergenMode) => {
    setPreferenceDraft((current) => ({
      ...current,
      allergenMode: mode,
      allergens: mode === 'custom' ? current.allergens : []
    }));
  };

  const toggleAllergen = (value: Allergen) => {
    setPreferenceDraft((current) => {
      if (current.allergenMode !== 'custom') {
        return { ...current, allergenMode: 'custom', allergens: [value] };
      }
      const has = current.allergens.includes(value);
      return {
        ...current,
        allergens: has ? current.allergens.filter((item) => item !== value) : [...current.allergens, value]
      };
    });
  };

  const savePreferences = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || savingPreferences) {
      return;
    }
    const budgetText = preferenceDraft.budgetInr.trim();
    const budgetPaise = budgetText === '' ? null : inrToPaise(budgetText);
    if (budgetText !== '' && budgetPaise === null) {
      setPreferenceError('Enter a valid budget amount in INR.');
      return;
    }

    const payload: ProfileUpdateInput = {
      diet: preferenceDraft.diet,
      allergens:
        preferenceDraft.allergenMode === 'unset'
          ? null
          : preferenceDraft.allergenMode === 'none'
            ? []
            : preferenceDraft.allergens.length > 0
              ? preferenceDraft.allergens
              : [],
      default_budget_paise: budgetPaise,
      max_spice_level: preferenceDraft.maxSpice
    };

    setSavingPreferences(true);
    setPreferenceError(null);
    setError(null);
    setNotice(null);
    try {
      await updateProfile(token, payload);
      setNotice('Preferences saved.');
      setEditingPreferences(false);
      setPreferenceDraft(emptyPreferenceDraft());
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setPreferenceError(errorMessage(err, 'Please try again.'));
    } finally {
      setSavingPreferences(false);
    }
  };

  const startAddAddress = () => {
    setEditingAddressId(null);
    setAddressForm(EMPTY_ADDRESS_FORM);
    setAddressError(null);
    setShowAddressForm(true);
  };

  const startEditAddress = (address: UserAddress) => {
    setEditingAddressId(address.id);
    setAddressForm({
      label: address.label,
      address_line: address.address_line,
      city: address.city
    });
    setAddressError(null);
    setShowAddressForm(true);
  };

  const cancelAddressForm = () => {
    setShowAddressForm(false);
    setEditingAddressId(null);
    setAddressForm(EMPTY_ADDRESS_FORM);
    setAddressError(null);
  };

  const submitAddress = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!token || savingAddress) {
      return;
    }
    const valid =
      addressForm.label.trim().length > 0 &&
      addressForm.address_line.trim().length > 0 &&
      addressForm.city.length > 0;
    if (!valid) {
      setAddressError('Check the address label, city, and delivery address.');
      return;
    }

    const editingId = editingAddressId;
    setSavingAddress(true);
    setAddressError(null);
    try {
      const payload: AddressInput = {
        label: addressForm.label.trim(),
        address_line: addressForm.address_line.trim(),
        city: addressForm.city
      };
      if (editingId) {
        await updateAddress(token, editingId, payload);
      } else {
        await createAddress(token, payload);
      }
      cancelAddressForm();
      setNotice(editingId ? 'Address updated.' : 'Address added.');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setAddressError(errorMessage(err, 'Please try again.'));
    } finally {
      setSavingAddress(false);
    }
  };

  const makeDefault = async (address: UserAddress) => {
    if (!token || defaultActionId) {
      return;
    }
    setDefaultActionId(address.id);
    setError(null);
    setNotice(null);
    try {
      await updateAddress(token, address.id, { is_default: true });
      setNotice('Default address updated.');
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await logout();
        return;
      }
      setError(errorMessage(err, 'Please try again.'));
    } finally {
      setDefaultActionId(null);
    }
  };

  if (!open) {
    return null;
  }

  const profileCity = profile?.profile.default_city ?? '';
  const cityOptions =
    profileCity && !SUPPORTED_CITY_OPTIONS.includes(profileCity)
      ? [profileCity, ...SUPPORTED_CITY_OPTIONS]
      : SUPPORTED_CITY_OPTIONS;
  const addressCityOptions =
    addressForm.city && !SUPPORTED_CITY_OPTIONS.includes(addressForm.city)
      ? [addressForm.city, ...SUPPORTED_CITY_OPTIONS]
      : SUPPORTED_CITY_OPTIONS;
  const dietLabel = profile?.profile.diet
    ? DIET_OPTIONS.find((option) => option.value === profile.profile.diet)?.label ?? profile.profile.diet
    : 'Not specified';
  const allergenText = (() => {
    const allergens = profile?.profile.allergens;
    if (allergens === null || allergens === undefined) {
      return 'Not specified';
    }
    if (allergens.length === 0) {
      return 'None';
    }
    return allergens
      .map((allergen) => ALLERGEN_OPTIONS.find((option) => option.value === allergen)?.label ?? allergen)
      .join(', ');
  })();
  const maxSpiceText = profile?.profile.max_spice_level == null ? 'Not set' : `${profile.profile.max_spice_level}/5`;

  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-label="Profile">
      <button
        type="button"
        aria-label="Close profile"
        onClick={onClose}
        className="absolute inset-0 bg-zinc-950/50"
      />
      <aside className="relative ml-auto flex h-full w-full max-w-lg flex-col border-l border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950">
        <header className="flex items-center justify-between border-b border-zinc-200 px-5 py-4 dark:border-zinc-800">
          <div>
            <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Profile</h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">Delivery location and saved addresses</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-xl border border-zinc-300 px-3 py-1.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
          >
            Close
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-5">
          {error && (
            <div role="alert" className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              {error}
            </div>
          )}
          {notice && (
            <div className="mb-4 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
              {notice}
            </div>
          )}

          {loading && !profile ? (
            <div className="space-y-4">
              {[0, 1, 2].map((item) => (
                <div key={item} className="h-32 animate-pulse rounded-2xl bg-zinc-100 dark:bg-zinc-900" />
              ))}
            </div>
          ) : profile ? (
            <div className="space-y-6">
              <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Profile information</h3>
                  {!editingPreferences && (
                    <button
                      type="button"
                      onClick={startEditPreferences}
                      className="rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                    >
                      Edit
                    </button>
                  )}
                </div>
                {editingPreferences ? (
                  <form onSubmit={savePreferences} className="mt-4 space-y-4">
                    {preferenceError && (
                      <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                        {preferenceError}
                      </div>
                    )}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                        Diet
                        <select
                          value={preferenceDraft.diet ?? ''}
                          onChange={(event) =>
                            setPreferenceDraft((current) => ({
                              ...current,
                              diet: event.target.value === '' ? null : (event.target.value as DietType)
                            }))
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                        >
                          <option value="">Not specified</option>
                          {DIET_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                        Budget (₹)
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          value={preferenceDraft.budgetInr}
                          onChange={(event) =>
                            setPreferenceDraft((current) => ({ ...current, budgetInr: event.target.value }))
                          }
                          placeholder="Not set"
                          className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                        />
                      </label>
                      <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                        Max spice
                        <select
                          value={preferenceDraft.maxSpice ?? ''}
                          onChange={(event) =>
                            setPreferenceDraft((current) => ({
                              ...current,
                              maxSpice: event.target.value === '' ? null : Number(event.target.value)
                            }))
                          }
                          className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                        >
                          <option value="">Not set</option>
                          {[0, 1, 2, 3, 4, 5].map((level) => (
                            <option key={level} value={level}>
                              {level}/5
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <fieldset>
                      <legend className="text-sm font-medium text-zinc-700 dark:text-zinc-300">Allergens</legend>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                          <input
                            type="checkbox"
                            checked={preferenceDraft.allergenMode === 'unset'}
                            onChange={() => setAllergenMode('unset')}
                          />
                          Not specified
                        </label>
                        <label className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                          <input
                            type="checkbox"
                            checked={preferenceDraft.allergenMode === 'none'}
                            onChange={() => setAllergenMode('none')}
                          />
                          None
                        </label>
                        {ALLERGEN_OPTIONS.map((option) => (
                          <label key={option.value} className="flex items-center gap-2 text-sm text-zinc-700 dark:text-zinc-300">
                            <input
                              type="checkbox"
                              checked={
                                preferenceDraft.allergenMode === 'custom' &&
                                preferenceDraft.allergens.includes(option.value)
                              }
                              onChange={() => toggleAllergen(option.value)}
                            />
                            {option.label}
                          </label>
                        ))}
                      </div>
                      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                        Choose Not specified, None, or select one or more allergens.
                      </p>
                    </fieldset>
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelPreferences}
                        className="rounded-xl border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingPreferences}
                        className="rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {savingPreferences ? 'Saving…' : 'Save preferences'}
                      </button>
                    </div>
                  </form>
                ) : (
                  <dl className="mt-3 grid gap-3 sm:grid-cols-2">
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Name</dt>
                      <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">{profile.user.full_name}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Email</dt>
                      <dd className="mt-1 truncate text-sm text-zinc-800 dark:text-zinc-200">{profile.user.email}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Diet</dt>
                      <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">{dietLabel}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Allergens</dt>
                      <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">{allergenText}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Budget</dt>
                      <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">{formatBudget(profile.profile.default_budget_paise)}</dd>
                    </div>
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">Max spice</dt>
                      <dd className="mt-1 text-sm text-zinc-800 dark:text-zinc-200">{maxSpiceText}</dd>
                    </div>
                  </dl>
                )}
              </section>

              <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Delivery location</h3>
                <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">
                  {delivery?.resolved
                    ? `Genie will use ${delivery.city ?? 'your saved location'} from your ${sourceLabel(delivery.source)}.`
                    : 'No delivery location yet. Add a default address or set a profile city.'}
                </p>
                {loading && profile && <p className="mt-1 text-xs text-zinc-400 dark:text-zinc-500">Refreshing…</p>}
              </section>

              <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Profile city</h3>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  Used only when you do not have a default delivery address.
                </p>
                <form onSubmit={saveCity} className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end">
                  <label className="flex-1 text-sm font-medium text-zinc-700 dark:text-zinc-300">
                    City
                    <select
                      value={cityDraft}
                      onChange={(event) => setCityDraft(event.target.value)}
                      className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                    >
                      <option value="">Not set</option>
                      {cityOptions.map((city) => (
                        <option key={city} value={city}>
                          {city}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="submit"
                    disabled={savingCity}
                    className="rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {savingCity ? 'Saving…' : 'Save city'}
                  </button>
                </form>
              </section>

              <section className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Delivery addresses</h3>
                    <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                      The default address is used for Genie delivery location.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={startAddAddress}
                    className="rounded-xl border border-orange-300 px-3 py-1.5 text-sm font-semibold text-orange-700 transition hover:bg-orange-50 dark:border-orange-800 dark:text-orange-300 dark:hover:bg-orange-950/40"
                  >
                    Add address
                  </button>
                </div>

                {addresses.length === 0 ? (
                  <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">No saved addresses yet.</p>
                ) : (
                  <ul className="mt-4 space-y-3">
                    {addresses.map((address) => (
                      <li key={address.id} className="rounded-2xl border border-zinc-200 p-4 dark:border-zinc-800">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">{address.label}</span>
                              {address.is_default && (
                                <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-semibold text-orange-700 dark:bg-orange-950/60 dark:text-orange-300">
                                  Default
                                </span>
                              )}
                            </div>
                            <div className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">{address.address_line}</div>
                            <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{address.city}</div>
                          </div>
                          <div className="flex shrink-0 flex-col gap-2 sm:flex-row">
                            {!address.is_default && (
                              <button
                                type="button"
                                onClick={() => void makeDefault(address)}
                                disabled={defaultActionId === address.id}
                                className="rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                              >
                                {defaultActionId === address.id ? 'Setting…' : 'Make default'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => startEditAddress(address)}
                              className="rounded-xl border border-zinc-300 px-3 py-1.5 text-xs font-semibold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                            >
                              Edit
                            </button>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {showAddressForm && (
                  <form onSubmit={submitAddress} className="mt-4 space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-900/80">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                        Label
                        <input
                          type="text"
                          value={addressForm.label}
                          onChange={(event) => setAddressForm((current) => ({ ...current, label: event.target.value }))}
                          required
                          maxLength={60}
                          placeholder="Home"
                          className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                        />
                      </label>
                      <label className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
                        City
                        <select
                          value={addressForm.city}
                          onChange={(event) => setAddressForm((current) => ({ ...current, city: event.target.value }))}
                          required
                          className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                        >
                          <option value="">Select city</option>
                          {addressCityOptions.map((city) => (
                            <option key={city} value={city}>
                              {city}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <label className="block text-sm font-medium text-zinc-700 dark:text-zinc-300">
                      Address line
                      <textarea
                        value={addressForm.address_line}
                        onChange={(event) => setAddressForm((current) => ({ ...current, address_line: event.target.value }))}
                        required
                        maxLength={300}
                        rows={2}
                        placeholder="Street, area, landmark"
                        className="mt-1 w-full rounded-xl border border-zinc-300 bg-white px-3 py-2 text-zinc-900 outline-none ring-orange-500/40 transition focus:border-orange-500 focus:ring-2 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-50"
                      />
                    </label>
                    {addressError && (
                      <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                        {addressError}
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={cancelAddressForm}
                        className="rounded-xl border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingAddress}
                        className="rounded-xl bg-gradient-to-r from-orange-500 to-rose-500 px-4 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {savingAddress ? 'Saving…' : editingAddressId ? 'Save changes' : 'Add address'}
                      </button>
                    </div>
                  </form>
                )}
              </section>
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
