'use client';

import { useState } from 'react';
import type { ToolResultMeta } from '../lib/api';

type ApproveOrderHandler = (previewId: string, highValueAcknowledged: boolean) => Promise<void>;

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
  const [acknowledged, setAcknowledged] = useState(false);
  const restaurant = asRecord(preview.restaurant);
  const items = asArray(preview.items);
  const total = moneyInr(preview, 'total_inr', 'total_paise');
  const expires = str(preview.expires_at);
  const highValue = boolLabel(preview.high_value_acknowledgement_required);
  const highValueRequired = highValue === 'Yes';
  const previewId = str(preview.id);
  const canApprove = typeof onApproveOrder === 'function' && previewId !== null && (!highValueRequired || acknowledged);

  const handleApprove = async () => {
    if (!onApproveOrder || previewId === null || pending || orderActionDisabled) {
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onApproveOrder(previewId, highValueRequired && acknowledged);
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
      {highValueRequired && (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 dark:border-amber-900/60 dark:bg-amber-950/40">
          <div className="text-xs font-medium text-amber-800 dark:text-amber-200">
            This order is above ₹2,000. Acknowledge the high-value total before placing it.
          </div>
          <label className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-amber-300 text-orange-600 focus:ring-orange-500"
            />
            <span>I acknowledge the high-value order total.</span>
          </label>
        </div>
      )}
      {canApprove && (
        <div className="space-y-2 pt-1">
          <button
            type="button"
            onClick={() => void handleApprove()}
            disabled={pending || orderActionDisabled === true || (highValueRequired && !acknowledged)}
            className="w-full rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 px-3 py-2 text-sm font-semibold text-white shadow-lg shadow-orange-500/25 transition hover:from-orange-600 hover:to-rose-600 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? 'Placing order…' : highValueRequired ? 'Acknowledge & place order' : 'Confirm & place order'}
          </button>
          {error && <div className="text-xs text-rose-700 dark:text-rose-300">{error}</div>}
        </div>
      )}
    </div>
  );
}

function FriendlyError({ title, detail, suggestion }: { title: string; detail: string | null; suggestion: string }) {
  const safeDetail = detail && detail.length > 180 ? `${detail.slice(0, 177)}…` : detail;
  return (
    <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
      <div className="font-medium">{title}</div>
      {safeDetail && <div className="mt-1 text-xs text-rose-700/90 dark:text-rose-300/90">{safeDetail}</div>}
      <div className="mt-1 text-xs text-rose-700/90 dark:text-rose-300/90">Try: {suggestion}</div>
    </div>
  );
}

function EmptyState({ title, suggestion }: { title: string; suggestion?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
      <div className="font-medium text-zinc-800 dark:text-zinc-100">{title}</div>
      {suggestion && <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{suggestion}</div>}
    </div>
  );
}

function DeliveryLocationSummary({ location }: { location: Record<string, unknown> | null }) {
  const resolved = location?.resolved === true;
  const city = location ? str(location.city) : null;
  const source = location ? str(location.source) : null;
  if (!resolved) {
    return <EmptyState title="No delivery location set" suggestion="Add an address or city so I can find nearby options." />;
  }
  const sourceLabel =
    source === 'default_address' ? 'From your default address' : source === 'profile_city' ? 'From your profile city' : null;
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="text-sm font-medium text-zinc-900 dark:text-zinc-50">Delivering to {city ?? 'your saved address'}</div>
      {sourceLabel && <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">{sourceLabel}</div>}
    </div>
  );
}

function ProfilePreferencesSummary({ record, title }: { record: Record<string, unknown>; title: string }) {
  const diet = str(record.diet);
  const city = str(record.default_city);
  const budget = moneyInr(record, 'default_budget_inr', 'default_budget_paise');
  const spice = num(record.max_spice_level);
  const allergens = Array.isArray(record.allergens)
    ? record.allergens.filter((item): item is string => typeof item === 'string')
    : null;
  const allergenText = allergens === null ? 'Not set' : allergens.length > 0 ? allergens.join(', ') : 'None';
  const rows = [
    diet ? `Diet: ${diet}` : null,
    city ? `City: ${city}` : null,
    budget ? `Budget: ${budget}` : null,
    spice !== null ? `Max spice: ${spice}/5` : null,
    `Allergens: ${allergenText}`
  ].filter((row): row is string => row !== null);
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{title}</div>
      <div className="mt-1 space-y-0.5 text-sm text-zinc-700 dark:text-zinc-200">
        {rows.map((row) => (
          <div key={row}>{row}</div>
        ))}
      </div>
    </div>
  );
}

function AddressCard({ address, badge }: { address: Record<string, unknown>; badge?: string }) {
  const label = str(address.label);
  const line = str(address.formatted_address) ?? str(address.address_line);
  const city = str(address.city);
  const isDefault = address.is_default === true;
  const badgeText = badge ?? (isDefault ? 'Default' : null);
  if (!line && !city) {
    return null;
  }
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-50">{label ?? 'Address'}</div>
          {line && <div className="mt-0.5 text-sm text-zinc-700 dark:text-zinc-200">{line}</div>}
          {city && <div className="text-xs text-zinc-500 dark:text-zinc-400">{city}</div>}
        </div>
        {badgeText && (
          <span className="shrink-0 rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-700 dark:bg-orange-950/50 dark:text-orange-300">
            {badgeText}
          </span>
        )}
      </div>
    </div>
  );
}

function AddressList({ record }: { record: Record<string, unknown> }) {
  const addresses = asArray(record.addresses);
  if (addresses.length === 0) {
    return <EmptyState title="No saved addresses" suggestion="Add a delivery address to get started." />;
  }
  return (
    <div className="space-y-2">
      {addresses.map((address, index) => (
        <AddressCard key={str(address.id) ?? index} address={address} />
      ))}
    </div>
  );
}

function ResolvedAddress({ record }: { record: Record<string, unknown> }) {
  const address = asRecord(record.address);
  if (!address) {
    return null;
  }
  return (
    <div className="space-y-2">
      <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Did you mean this address?</div>
      <AddressCard address={address} badge="Review before saving" />
    </div>
  );
}

function toolErrorDetails(response: Record<string, unknown>): { code: string; detail: string | null } | null {
  const error = str(response.error);
  if (error !== 'TOOL_ERROR') {
    return null;
  }
  const message = str(response.message) ?? '';
  const separator = message.indexOf(':');
  if (separator > 0) {
    const detail = message.slice(separator + 1).trim();
    return { code: message.slice(0, separator).trim(), detail: detail.length > 0 ? detail : null };
  }
  return { code: 'TOOL_ERROR', detail: message.length > 0 ? message : null };
}

function toolErrorGuidance(name: string, code: string): { title: string; suggestion: string } {
  switch (code) {
    case 'EMPTY_CART':
      return { title: 'Your cart is empty', suggestion: 'Add a dish or ask me to find restaurants first.' };
    case 'GUARDRAIL_VIOLATION':
    case 'DIET_VIOLATION':
    case 'ALLERGEN_MATCH':
    case 'ALLERGEN_UNKNOWN':
    case 'ALLERGEN_MALFORMED':
    case 'SPICE_LIMIT_EXCEEDED':
    case 'BUDGET_EXCEEDED':
      return { title: 'That choice conflicts with your food preferences', suggestion: 'Try a different dish or update your preferences.' };
    case 'DIFFERENT_RESTAURANT':
      return { title: 'Your cart has items from another restaurant', suggestion: 'Clear the cart or stick to one restaurant.' };
    case 'DISH_NOT_FOUND':
    case 'RESTAURANT_NOT_FOUND':
    case 'HTTP_404':
      return { title: 'I couldn’t find that restaurant or dish', suggestion: 'Try a different name or browse options.' };
    case 'PREVIEW_NOT_FOUND':
    case 'PREVIEW_STALE':
    case 'PREVIEW_EXPIRED':
    case 'PREVIEW_ALREADY_USED':
      return { title: 'That checkout preview is no longer valid', suggestion: 'Ask me to prepare a fresh preview.' };
    case 'ORDER_NOT_FOUND':
      return { title: 'I couldn’t find that order', suggestion: 'Check the order or ask me to track your latest order.' };
    case 'ORDER_NOT_CANCELLABLE':
      return { title: 'That order can’t be cancelled right now', suggestion: 'It may already be preparing or delivered.' };
    case 'HIGH_VALUE_ACKNOWLEDGEMENT_REQUIRED':
      return { title: 'This order needs your acknowledgement', suggestion: 'Review the preview and confirm the high-value total.' };
    case 'SESSION_REQUIRED':
    case 'AUTH_REQUIRED':
    case 'HTTP_401':
      return { title: 'Please sign in again', suggestion: 'Log in and retry.' };
    case 'TIMEOUT':
    case 'CONNECTION_ERROR':
      return { title: 'The service is taking too long', suggestion: 'Please try again in a moment.' };
    case 'VALIDATION_ERROR':
      if (name === 'search_restaurants') {
        return { title: 'I couldn’t search with those details', suggestion: 'Try a supported city or add a delivery address.' };
      }
      return { title: 'I couldn’t use those details', suggestion: 'Try rephrasing or check your input.' };
    default:
      if (code.startsWith('HTTP_5')) {
        return { title: 'The service is unavailable right now', suggestion: 'Please try again in a moment.' };
      }
      return { title: 'Something went wrong', suggestion: 'Please try again or rephrase your request.' };
  }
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
    return null;
  }

  const toolError = toolErrorDetails(record);
  if (toolError) {
    const guidance = toolErrorGuidance(name, toolError.code);
    return <FriendlyError title={guidance.title} detail={toolError.detail} suggestion={guidance.suggestion} />;
  }
  if (str(record.error)) {
    return null;
  }

  if (name === 'search_restaurants') {
    const restaurants = asArray(record.restaurants);
    const location = asRecord(record.location);
    const city = location ? str(location.city) : null;
    if (restaurants.length === 0) {
      return (
        <EmptyState
          title={`No matching restaurants found${city ? ` in ${city}` : ''}`}
          suggestion="Try a different city, cuisine, or fewer filters."
        />
      );
    }
    return (
      <div className="space-y-2">
        {restaurants.slice(0, 5).map((restaurant, index) => (
          <RestaurantLine key={str(restaurant.id) ?? index} restaurant={restaurant} />
        ))}
        {restaurants.length > 5 && <div className="text-xs text-zinc-500 dark:text-zinc-400">+{restaurants.length - 5} more restaurants</div>}
      </div>
    );
  }

  if (name === 'get_menu') {
    const restaurant = asRecord(record.restaurant);
    const dishes = asArray(record.dishes);
    return (
      <div className="space-y-2">
        {restaurant && <RestaurantLine restaurant={restaurant} />}
        {dishes.length === 0 ? (
          <EmptyState title="No dishes matched those filters" suggestion="Try removing filters or choosing another restaurant." />
        ) : (
          <>
            {dishes.slice(0, 8).map((dish, index) => (
              <DishLine key={str(dish.id) ?? index} dish={dish} />
            ))}
            {dishes.length > 8 && <div className="text-xs text-zinc-500 dark:text-zinc-400">+{dishes.length - 8} more dishes</div>}
          </>
        )}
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

  if (name === 'get_delivery_location') {
    return <DeliveryLocationSummary location={asRecord(record.location)} />;
  }

  if (name === 'get_profile_preferences') {
    return <ProfilePreferencesSummary record={record} title="Your food preferences" />;
  }

  if (name === 'update_profile_preferences') {
    const profile = asRecord(record.profile);
    return profile ? <ProfilePreferencesSummary record={profile} title="Preferences updated" /> : null;
  }

  if (name === 'list_addresses') {
    return <AddressList record={record} />;
  }

  if (name === 'resolve_address') {
    return <ResolvedAddress record={record} />;
  }

  if (name === 'save_address' || name === 'set_default_address') {
    const address = asRecord(record.address);
    return address ? (
      <AddressCard address={address} badge={name === 'set_default_address' ? 'Default address' : 'Saved address'} />
    ) : null;
  }

  return null;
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
  return <ToolResultBody name={result.name} response={result.response} onApproveOrder={onApproveOrder} orderActionDisabled={orderActionDisabled} />;
}
