export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AuthUser {
  id: string;
  email: string;
  full_name: string;
}

export interface AuthResult {
  token: string;
  expires_at: string;
  token_kind: 'session' | 'eval';
  user: AuthUser;
  profile: unknown;
}

export interface ConversationSummary {
  id: string;
  title: string | null;
  version: number;
  last_message_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationMessage {
  id: string;
  conversation_id: string;
  seq: number;
  payload: unknown;
  created_at: string;
}

export interface ConversationWithMessages {
  conversation: ConversationSummary;
  messages: ConversationMessage[];
}

export interface ToolCallMeta {
  name: string;
  status: string;
}

export interface ToolResultMeta {
  name: string;
  response: unknown;
}

export interface OrderApprovalRef {
  preview_id: string;
  approval_id: string;
  high_value_acknowledged?: true;
}

export interface OrderApproval {
  id: string;
  preview_id: string;
  expires_at: string;
}

export interface ChatTurnResponse {
  conversation_id: string;
  text: string;
  tool_calls: ToolCallMeta[];
  tool_results: ToolResultMeta[];
  turns_used: number;
  limit_exceeded: boolean;
  persisted_messages?: number | undefined;
}

export type DietType = 'jain' | 'veg' | 'eggetarian' | 'nonveg';
export type Allergen = 'dairy' | 'egg' | 'gluten' | 'peanut' | 'shellfish' | 'soy' | 'tree_nut';

export interface UserProfile {
  user_id: string;
  diet: DietType | null;
  allergens: Allergen[] | null;
  default_city: string | null;
  default_budget_paise: number | null;
  max_spice_level: number | null;
  created_at: string;
  updated_at: string;
}

export interface ProfileBundle {
  user: AuthUser;
  profile: UserProfile;
}

export interface UserAddress {
  id: string;
  user_id: string;
  label: string;
  address_line: string;
  city: string;
  lat: number;
  lng: number;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface AddressInput {
  label: string;
  address_line: string;
  city: string;
  lat?: number;
  lng?: number;
  is_default?: boolean;
}

export interface DeliveryLocation {
  resolved: boolean;
  source: 'default_address' | 'profile_city' | null;
  city: string | null;
  has_coordinates: boolean;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  token?: string | null;
  body?: unknown;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  const response = await fetch(`/api${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });

  if (response.status === 204) {
    return undefined as T;
  }

  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
    const message = typeof record.error === 'string' ? record.error : 'Request failed';
    const code = typeof record.code === 'string' ? record.code : 'REQUEST_FAILED';
    throw new ApiError(response.status, message, code);
  }
  return data as T;
}

export function signup(input: {
  email: string;
  password: string;
  full_name: string;
}): Promise<AuthResult> {
  return request<AuthResult>('/auth/signup', { method: 'POST', body: input });
}

export function login(input: { email: string; password: string }): Promise<AuthResult> {
  return request<AuthResult>('/auth/login', { method: 'POST', body: input });
}

export function logout(token: string): Promise<void> {
  return request<void>('/auth/logout', { method: 'POST', token });
}

export function listConversations(token: string): Promise<{ conversations: ConversationSummary[] }> {
  return request<{ conversations: ConversationSummary[] }>('/conversations', { token });
}

export function getConversation(token: string, id: string): Promise<ConversationWithMessages> {
  return request<ConversationWithMessages>(`/conversations/${id}`, { token });
}

export function sendChatTurn(
  token: string,
  input: { message: string; conversation_id?: string; order_approval?: OrderApprovalRef }
): Promise<ChatTurnResponse> {
  const body: Record<string, unknown> = { message: input.message };
  if (input.conversation_id) {
    body.conversation_id = input.conversation_id;
  }
  if (input.order_approval) {
    body.order_approval = input.order_approval;
  }
  return request<ChatTurnResponse>('/chat/turn', {
    method: 'POST',
    token,
    body
  }).then((data) => ({
    conversation_id: data.conversation_id,
    text: data.text,
    tool_calls: Array.isArray(data.tool_calls) ? data.tool_calls : [],
    tool_results: Array.isArray(data.tool_results) ? data.tool_results : [],
    turns_used: data.turns_used,
    limit_exceeded: data.limit_exceeded,
    ...(data.persisted_messages !== undefined ? { persisted_messages: data.persisted_messages } : {})
  }));
}

export function getProfile(token: string): Promise<ProfileBundle> {
  return request<ProfileBundle>('/profile', { token });
}

export interface ProfileUpdateInput {
  full_name?: string;
  diet?: DietType | null;
  allergens?: Allergen[] | null;
  default_city?: string | null;
  default_budget_paise?: number | null;
  max_spice_level?: number | null;
}

export function updateProfile(
  token: string,
  input: ProfileUpdateInput
): Promise<ProfileBundle> {
  return request<ProfileBundle>('/profile', { method: 'PATCH', token, body: input });
}

export function getDeliveryLocation(token: string): Promise<{ location: DeliveryLocation }> {
  return request<{ location: DeliveryLocation }>('/profile/delivery-location', { token });
}

export function listAddresses(token: string): Promise<{ addresses: UserAddress[]; count: number }> {
  return request<{ addresses: UserAddress[]; count: number }>('/addresses', { token });
}

export function createAddress(token: string, input: AddressInput): Promise<{ address: UserAddress }> {
  return request<{ address: UserAddress }>('/addresses', { method: 'POST', token, body: input });
}

export function updateAddress(
  token: string,
  id: string,
  input: Partial<AddressInput>
): Promise<{ address: UserAddress }> {
  return request<{ address: UserAddress }>(`/addresses/${id}`, { method: 'PATCH', token, body: input });
}

export function approveCheckoutPreview(
  token: string,
  previewId: string
): Promise<{ approval: OrderApproval }> {
  return request<{ approval: OrderApproval }>(`/checkout/previews/${encodeURIComponent(previewId)}/approve`, {
    method: 'POST',
    token
  });
}
