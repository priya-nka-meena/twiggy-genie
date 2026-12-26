'use client';

import { useState } from 'react';
import type { ToolResultMeta } from '../lib/api';

type ApproveOrderHandler = (previewId: string) => Promise<void>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter((item): item is Record<string, unknown> => item !== null) : [];
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function moneyInr(record: Record<string, unknown>, inrKey: string, paiseKey: string): string | null {
  const inr = num(record[inrKey]);
  if (inr !== null) {
    return `₹${inr.toFixed(2)}`;
  }
  const paise = num(record[paiseKey]);
  if (paise !== null) {
    return `₹${(paise / 100).toFixed(2)}`;
  }
  return null;
}

function boolLabel(value: unknown): string | null {
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  return null;
}

function ErrorResult({ response }: { response: Record<string, unknown> }) {
  const message = str(response.message) ?? str(response.error) ?? 'Tool call failed';
  return <div className="text-sm text-rose-700 dark:text-rose-300">{message}</div>;
}

function RestaurantLine({ restaurant }: { restaurant: Record<string, unknown> }) {
  const name = str(restaurant.name) ?? 'Restaurant';
  const cuisine = str(restaurant.cuisine);
  const city = str(restaurant.city);
  const rating = num(restaurant.rating);
  const open = boolLabel(restaurant.is_currently_open ?? restaurant.is_open);
  const eta = num(restaurant.eta_minutes);
  const distance = num(restaurant.distance_km);
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-50">{name}</div>
          <div className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
            {[cuisine, city].filter(Boolean).join(' • ')}
          </div>
        </div>
        <div className="shrink-0 text-right text-xs text-zinc-500 dark:text-zinc-400">
          {rating !== null && <div>★ {rating.toFixed(1)}</div>}
          {open && <div>{open === 'Yes' ? 'Open' : 'Closed'}</div>}
        </div>
      </div>
      {(eta !== null || distance !== null) && (
        <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {eta !== null ? `${eta} min ETA` : ''}
          {eta !== null && distance !== null ? ' • ' : ''}
          {distance !== null ? `${distance.toFixed(1)} km` : ''}
        </div>
      )}
    </div>
  );
}

function DishLine({ dish }: { dish: Record<string, unknown> }) {
  const name = str(dish.name) ?? 'Dish';
  const veg = str(dish.veg_type);
  const spice = num(dish.spice_level);
  const prep = num(dish.prep_minutes);
  const rating = num(dish.rating);
  const price = moneyInr(dish, 'price_inr', 'price_paise');
  const allergens = str(dish.allergen_safety_note);
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">{name}</div>
          <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {[veg, spice !== null ? `Spice ${spice}/5` : null, prep !== null ? `${prep} min` : null, rating !== null ? `★ ${rating.toFixed(1)}` : null]
              .filter(Boolean)
              .join(' • ')}
          </div>
          {allergens && <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{allergens}</div>}
        </div>
        {price && <div className="shrink-0 text-sm font-semibold text-zinc-900 dark:text-zinc-50">{price}</div>}
      </div>
    </div>
  );
}

function CartItems({ cart }: { cart: Record<string, unknown> }) {
  const items = asArray(cart.items);
  const restaurant = asRecord(cart.restaurant);
  const subtotal = moneyInr(cart, 'subtotal_inr', 'subtotal_paise');
  const itemCount = num(cart.item_count);
  const pricingNote = str(cart.pricing_note);
  const safetyNotes = Array.isArray(cart.safety_notes)
    ? cart.safety_notes.filter((note): note is string => typeof note === 'string' && note.trim().length > 0)
    : [];
  return (
    <div className="space-y-2">
      {restaurant && <RestaurantLine restaurant={restaurant} />}
      {items.length === 0 ? (
        <div className="text-sm text-zinc-500 dark:text-zinc-400">Cart is empty.</div>
      ) : (
        items.map((item, index) => {
          const name = str(item.dish_name) ?? 'Item';
          const qty = num(item.quantity);
          const total = moneyInr(item, 'line_total_inr', 'line_total_paise');
          return (
            <div key={str(item.id) ?? index} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-950">
              <div className="min-w-0">
                <div className="truncate font-medium text-zinc-900 dark:text-zinc-50">{name}</div>
                <div className="text-xs text-zinc-500 dark:text-zinc-400">Qty {qty ?? '—'}</div>
              </div>
              {total && <div className="font-semibold text-zinc-900 dark:text-zinc-50">{total}</div>}
            </div>
          );
        })
      )}
      <div className="flex items-center justify-between text-sm text-zinc-600 dark:text-zinc-300">
        <span>{itemCount !== null ? `${itemCount} item${itemCount === 1 ? '' : 's'}` : 'Cart'}</span>
        {subtotal && <span className="font-semibold">Subtotal {subtotal}</span>}
      </div>
      {pricingNote && <div className="text-xs text-zinc-500 dark:text-zinc-400">{pricingNote}</div>}
      {safetyNotes.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-amber-700 dark:text-amber-300">
          {safetyNotes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function OrderSummary({ order }: { order: Record<string, unknown> }) {
  const status = str(order.status);
  const restaurant = asRecord(order.restaurant);
  const items = asArray(order.items);
  const total = moneyInr(order, 'total_inr', 'total_paise');
  const eta = num(order.eta_minutes);
  const prep = num(order.prep_minutes);
  const travel = num(order.travel_minutes);
  return (
    <div className="space-y-2">
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-200">
        Order status: <span className="font-semibold">{status ?? 'unknown'}</span>
        {eta !== null && <span> • ETA {eta} min</span>}
        {prep !== null && <span> • Prep {prep} min</span>}
        {travel !== null && <span> • Travel {travel} min</span>}
      </div>
      {restaurant && <RestaurantLine restaurant={restaurant} />}
      {items.slice(0, 6).map((item, index) => {
        const name = str(item.dish_name) ?? 'Item';
        const qty = num(item.quantity);
        const totalItem = moneyInr(item, 'line_total_inr', 'line_total_paise');
        return (
          <div key={str(item.id) ?? index} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-950">
            <div className="min-w-0">
              <div className="truncate font-medium text-zinc-900 dark:text-zinc-50">{name}</div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">Qty {qty ?? '—'}</div>
            </div>
            {totalItem && <div className="font-semibold text-zinc-900 dark:text-zinc-50">{totalItem}</div>}
          </div>
        );
      })}
      {items.length > 6 && <div className="text-xs text-zinc-500 dark:text-zinc-400">+{items.length - 6} more items</div>}
      {total && <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Total {total}</div>}
    </div>
  );
}

function PreviewSummary({
  preview,
  onApproveOrder,
  orderActionDisabled
}: {
  preview: Record<string, unknown>;
  onApproveOrder?: ApproveOrderHandler;
  orderActionDisabled?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restaurant = asRecord(preview.restaurant);
  const items = asArray(preview.items);
  const total = moneyInr(preview, 'total_inr', 'total_paise');
  const expires = str(preview.expires_at);
  const highValue = boolLabel(preview.high_value_acknowledgement_required);
  const previewId = str(preview.id);
  const canApprove = typeof onApproveOrder === 'function' && previewId !== null;

  const handleApprove = async () => {
    if (!onApproveOrder || previewId === null || pending || orderActionDisabled) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onApproveOrder(previewId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not place order');
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="space-y-2">
      {restaurant && <RestaurantLine restaurant={restaurant} />}
      {items.slice(0, 6).map((item, index) => {
        const name = str(item.dish_name) ?? 'Item';
        const qty = num(item.quantity);
        const totalItem = moneyInr(item, 'line_total_inr', 'line_total_paise');
        return (
          <div key={str(item.id) ?? index} className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm dark:border-zinc-800 dark:bg-zinc-950">
            <div className="min-w-0">
              <div className="truncate font-medium text-zinc-900 dark:text-zinc-50">{name}</div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">Qty {qty ?? '—'}</div>
            </div>
            {totalItem && <div className="font-semibold text-zinc-900 dark:text-zinc-50">{totalItem}</div>}
          </div>
        );
      })}
      <div className="flex items-center justify-between text-sm">
        <span className="text-zinc-600 dark:text-zinc-300">Preview total</span>
        {total && <span className="font-semibold text-zinc-900 dark:text-zinc-50">{total}</span>}
      </div>
      {expires && <div className="text-xs text-zinc-500 dark:text-zinc-400">Expires {new Date(expires).toLocaleString()}</div>}
      {highValue === 'Yes' && (
        <div className="text-xs text-amber-700 dark:text-amber-300">High-value acknowledgement may be required before ordering.</div>
      )}
      {canApprove && (
        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => void handleApprove()}
            disabled={pending || orderActionDisabled === true}
            className="w-full rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 px-3 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? 'Placing order…' : 'Confirm & place order'}
          </button>
          {error && <div className="text-xs text-rose-700 dark:text-rose-300">{error}</div>}
        </div>
      )}
    </div>
  );
}

function ToolResultBody({
  name,
  response,
  onApproveOrder,
  orderActionDisabled
}: {
  name: string;
  response: unknown;
  onApproveOrder?: ApproveOrderHandler;
  orderActionDisabled?: boolean;
}) {
  const record = asRecord(response);
  if (!record) {
    return <div className="text-sm text-zinc-600 dark:text-zinc-300">{String(response)}</div>;
  }
  if (str(record.error) || str(record.message) && str(record.error)) {
    return <ErrorResult response={record} />;
  }

  if (name === 'search_restaurants') {
    const restaurants = asArray(record.restaurants);
    if (restaurants.length > 0) {
      return (
        <div className="space-y-2">
          {restaurants.slice(0, 5).map((restaurant, index) => (
            <RestaurantLine key={str(restaurant.id) ?? index} restaurant={restaurant} />
          ))}
          {restaurants.length > 5 && <div className="text-xs text-zinc-500 dark:text-zinc-400">+{restaurants.length - 5} more restaurants</div>}
        </div>
      );
    }
  }

  if (name === 'get_menu') {
    const restaurant = asRecord(record.restaurant);
    const dishes = asArray(record.dishes);
    return (
      <div className="space-y-2">
        {restaurant && <RestaurantLine restaurant={restaurant} />}
        {dishes.slice(0, 8).map((dish, index) => (
          <DishLine key={str(dish.id) ?? index} dish={dish} />
        ))}
        {dishes.length > 8 && <div className="text-xs text-zinc-500 dark:text-zinc-400">+{dishes.length - 8} more dishes</div>}
        {dishes.length === 0 && <div className="text-sm text-zinc-500 dark:text-zinc-400">No dishes returned.</div>}
      </div>
    );
  }

  if (['view_cart', 'add_to_cart', 'update_cart_item', 'remove_cart_item', 'clear_cart'].includes(name)) {
    const cart = asRecord(record.cart) ?? record;
    return <CartItems cart={cart} />;
  }

  if (name === 'preview_order') {
    const preview = asRecord(record.preview) ?? record;
    return <PreviewSummary preview={preview} onApproveOrder={onApproveOrder} orderActionDisabled={orderActionDisabled} />;
  }

  if (['place_order', 'track_order', 'cancel_order'].includes(name)) {
    const order = asRecord(record.order) ?? record;
    return <OrderSummary order={order} />;
  }

  return (
    <details className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
      <summary className="cursor-pointer text-xs font-medium text-zinc-600 dark:text-zinc-300">View raw result</summary>
      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs text-zinc-600 dark:text-zinc-300">
        {JSON.stringify(response, null, 2)}
      </pre>
    </details>
  );
}

export function ToolResultView({
  result,
  onApproveOrder,
  orderActionDisabled
}: {
  result: ToolResultMeta;
  onApproveOrder?: ApproveOrderHandler;
  orderActionDisabled?: boolean;
}) {
  const label = result.name.replace(/_/g, ' ');
  return (
    <div className="rounded-2xl border border-zinc-200 bg-zinc-50/80 p-3 dark:border-zinc-800 dark:bg-zinc-900/60">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        <span aria-hidden="true">🧾</span>
        {label}
      </div>
      <ToolResultBody name={result.name} response={result.response} onApproveOrder={onApproveOrder} orderActionDisabled={orderActionDisabled} />
    </div>
  );
}
