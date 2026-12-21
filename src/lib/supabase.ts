// Klient Supabase (tryb cloud). Brak env = cloudConfigured false, aplikacja dziala jak dotad.
import { createClient, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js'
import { Capacitor } from '@capacitor/core'
import { Preferences } from '@capacitor/preferences'

function readEnv(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

const supabaseUrl = readEnv(import.meta.env.VITE_SUPABASE_URL)
const supabaseKey = readEnv(import.meta.env.VITE_SUPABASE_ANON_KEY)

/** True tylko gdy w buildzie sa oba klucze VITE_SUPABASE_URL i VITE_SUPABASE_ANON_KEY. */
export const cloudConfigured = Boolean(supabaseUrl && supabaseKey)

export const isNativePlatform = (() => {
  try {
    return Boolean(Capacitor.isNativePlatform?.())
  } catch {
    return false
  }
})()

// W natywnym WebView (Capacitor iOS) sesja i verifier PKCE trzymamy w Preferences,
// bo localStorage WKWebView bywa czyszczony miedzy aktualizacjami apki.
const nativePreferencesStorage: SupportedStorage = {
  async getItem(key: string): Promise<string | null> {
    try {
      const result = await Preferences.get({ key })
      return result.value ?? null
    } catch {
      return null
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    try {
      await Preferences.set({ key, value })
    } catch {
      /* brak miejsca / blad pluginu: sesja zostaje w pamieci klienta */
    }
  },
  async removeItem(key: string): Promise<void> {
    try {
      await Preferences.remove({ key })
    } catch {
      /* ignorujemy */
    }
  },
}

export const supabase: SupabaseClient | null = cloudConfigured
  ? createClient(supabaseUrl, supabaseKey, {
      auth: {
        flowType: 'pkce',
        // Web: supabase-js sam wymienia ?code=... na sesje. Natywka: wlasny deep link.
        detectSessionInUrl: !isNativePlatform,
        persistSession: true,
        autoRefreshToken: true,
        ...(isNativePlatform ? { storage: nativePreferencesStorage } : {}),
      },
    })
  : null

export const nativeAuthRedirectUrl = 'app.librarium.mobile://auth-callback'
