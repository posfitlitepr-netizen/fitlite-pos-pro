import { supabase } from './integrations/supabase/client';

declare global {
  interface Window {
    FitLiteApp?: { hydrate: (payload: Record<string, any>) => void };
    FitLiteSupabase?: {
      loginWithPassword: (email: string, password: string) => Promise<{ ok: boolean; error?: string; user?: any }>;
      signupWithPassword: (params: { name: string; email: string; password: string; mobile?: string }) => Promise<{ ok: boolean; error?: string; user?: any }>;
      hydrateFromDb: (restId?: string) => Promise<void>;
    };
  }
}

async function hydrateFromDb(restId?: string) {
  if (!supabase || !restId) return;
  const [restRes, menuRes, billRes] = await Promise.all([
    supabase.from('restaurants').select('*').eq('id', restId).maybeSingle(),
    supabase.from('menu_items').select('*').eq('rest_id', restId),
    supabase.from('bill_history').select('*').eq('rest_id', restId).order('created_at', { ascending: false }).limit(200),
  ]);
  const payload: Record<string, any> = {};
  if (menuRes.data) payload.menu = menuRes.data;
  if (billRes.data) payload.billHistory = billRes.data;
  if (restRes.data) {
    payload.profile = { restaurantName: restRes.data.name, gstin: restRes.data.gstin || '', address: restRes.data.address || '', upiId: restRes.data.upi_id || '' };
    payload.subscription = { planId: restRes.data.plan || 'FREE', status: restRes.data.status || 'Active', billingCycle: 'monthly' };
  }
  window.FitLiteApp?.hydrate(payload);
}

async function loginWithPassword(email: string, password: string) {
  if (!supabase) return { ok: false, error: 'Supabase not configured' };
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) return { ok: false, error: error?.message || 'Invalid email or password' };
  return { ok: true, user: data.user };
}

async function signupWithPassword(params: { name: string; email: string; password: string; mobile?: string }) {
  if (!supabase) return { ok: false, error: 'Supabase not configured' };
  const { data, error } = await supabase.auth.signUp({
    email: params.email.trim(),
    password: params.password,
    options: { data: { restaurant_name: params.name, mobile: params.mobile || '' } }
  });
  if (error || !data.user) return { ok: false, error: error?.message || 'Signup failed' };
  return { ok: true, user: data.user };
}

window.FitLiteSupabase = { loginWithPassword, signupWithPassword, hydrateFromDb };
