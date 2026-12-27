import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase-client';
import toast from 'react-hot-toast';
import {
  LOCALES,
  detectLocale,
  readBrowserSignals,
  saveLocaleChoice,
  setActiveLocale,
  isLocale,
  type Locale,
} from '../i18n/locale';
import { EN, tx as translateUi } from '../i18n/messages';

interface Translations {
  [key: string]: {
    [locale: string]: string;
  };
}

interface TranslationContextType {
  locale: string;
  setLocale: (locale: string) => void;
  t: (key: string, params?: { default: string; [key: string]: string | number }) => string;
  /** Translate a French UI string into the active language (French returns it unchanged). */
  tx: (text: string) => string;
  loading: boolean;
  availableLocales: string[];
}

const TranslationContext = createContext<TranslationContextType | undefined>(undefined);

function initialLocale(): Locale {
  const detected = detectLocale(readBrowserSignals());
  if (detected.fromUrl) saveLocaleChoice(detected.locale);
  setActiveLocale(detected.locale);
  if (typeof document !== 'undefined') document.documentElement.lang = detected.locale;
  return detected.locale;
}

export function TranslationProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);
  const [translations, setTranslations] = useState<Translations>({});
  const [loading, setLoading] = useState(true);
  const availableLocales = LOCALES;

  // Keep module-level formatters (dates, prices) in sync before children render.
  setActiveLocale(locale);

  useEffect(() => {
    document.documentElement.lang = locale;
    setActiveLocale(locale);
  }, [locale]);

  useEffect(() => {
    fetchTranslations();
    // French DB strings are loaded once; English comes from the bundled dictionary.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLocale = useCallback((next: string) => {
    if (!isLocale(next)) return;
    saveLocaleChoice(next);
    setActiveLocale(next);
    if (typeof document !== 'undefined') document.documentElement.lang = next;
    setLocaleState(next);
  }, []);

  const TRANS_CACHE_KEY   = 'temba_translations_fr';
  const TRANS_CACHE_TS    = 'temba_translations_fr_ts';
  const TRANS_TTL_MS      = 24 * 60 * 60 * 1000; // 24 hours

  const fetchTranslations = async () => {
    try {
      setLoading(true);

      // Serve from localStorage if still fresh (translations never change mid-session)
      try {
        const ts = Number(localStorage.getItem(TRANS_CACHE_TS) ?? 0);
        if (Date.now() - ts < TRANS_TTL_MS) {
          const cached = localStorage.getItem(TRANS_CACHE_KEY);
          if (cached) {
            setTranslations(JSON.parse(cached));
            setLoading(false);
            return;
          }
        }
      } catch { /* ignore localStorage errors */ }

      const { data, error } = await supabase
        .from('translations')
        .select('key, locale, content')
        .eq('locale', 'fr');

      if (error) throw error;

      const translationsMap = (data || []).reduce((acc, { key, locale, content }) => {
        if (!acc[key]) acc[key] = {};
        acc[key][locale] = content;
        return acc;
      }, {} as Translations);

      setTranslations(translationsMap);

      // Persist to localStorage for next load
      try {
        localStorage.setItem(TRANS_CACHE_KEY, JSON.stringify(translationsMap));
        localStorage.setItem(TRANS_CACHE_TS, String(Date.now()));
      } catch { /* quota exceeded — skip */ }
    } catch (error) {
      console.error('Erreur lors du chargement des traductions:', error);
      toast.error('Échec du chargement des traductions');
    } finally {
      setLoading(false);
    }
  };

  const t = (key: string, params?: { default: string; [key: string]: string | number }): string => {
    // Get translation for current locale
    let translation = translations[key]?.[locale];

    if (locale === 'en' && !translation) {
      // Bundled English first (no network), then the English version of the French DB string / default.
      translation = EN[key] ?? translateUi(translations[key]?.fr ?? params?.default ?? key, 'en');
    }

    // If no translation found, use default or key
    if (!translation) {
      translation = params?.default || key;
    }
    
    // Replace parameters if provided
    if (params) {
      Object.entries(params).forEach(([param, value]) => {
        if (param !== 'default') {
          translation = translation.replace(`{${param}}`, String(value));
        }
      });
    }
    
    return translation;
  };

  const tx = useCallback((text: string) => translateUi(text, locale), [locale]);

  const value = useMemo(
    () => ({ locale, setLocale, t, tx, loading, availableLocales }),
    // t closes over translations + locale
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, setLocale, translations, loading, tx],
  );

  return (
    <TranslationContext.Provider value={value}>
      {children}
    </TranslationContext.Provider>
  );
}

export function useTranslation() {
  const context = useContext(TranslationContext);
  if (context === undefined) {
    throw new Error('useTranslation doit être utilisé à l\'intérieur d\'un TranslationProvider');
  }
  return context;
}

/**
 * Translator for French UI copy. Falls back to French outside a provider so
 * isolated component tests keep rendering the original French strings.
 */
export function useTx(): (text: string) => string {
  const context = useContext(TranslationContext);
  const locale = context?.locale;
  return useCallback((text: string) => translateUi(text, locale === 'en' ? 'en' : 'fr'), [locale]);
}
