import { useTranslation } from '../../context/TranslationContext';

const OPTIONS = [
  { code: 'fr', label: 'FR', name: 'Français' },
  { code: 'en', label: 'EN', name: 'English' },
] as const;

/** Compact FR | EN switch. `tone="dark"` is for the transparent header over the blue hero. */
export default function LanguageSelector({
  tone = 'light',
  className = '',
}: {
  tone?: 'light' | 'dark';
  className?: string;
}) {
  const { locale, setLocale } = useTranslation();
  const dark = tone === 'dark';
  return (
    <div
      role="group"
      aria-label={locale === 'en' ? 'Language' : 'Langue'}
      className={`inline-flex h-8 shrink-0 items-center rounded-lg border text-[12.5px] font-semibold ${dark ? 'border-white/30' : 'border-line'} ${className}`}
    >
      {OPTIONS.map((option, index) => {
        const on = locale === option.code;
        return (
          <span key={option.code} className="inline-flex h-full items-center">
            {index > 0 && <span aria-hidden className={`h-3.5 w-px ${dark ? 'bg-white/30' : 'bg-line'}`} />}
            <button
              type="button"
              lang={option.code}
              aria-pressed={on}
              aria-label={option.name}
              onClick={() => setLocale(option.code)}
              className={`h-full px-2 transition-colors ${
                on
                  ? dark ? 'text-white' : 'text-ink'
                  : dark ? 'text-white/55 hover:text-white' : 'text-ink-4 hover:text-ink'
              }`}
            >
              {option.label}
            </button>
          </span>
        );
      })}
    </div>
  );
}
