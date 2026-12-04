import { Globe } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ToggleSwitch } from "@/components/ui/toggle-switch";
import { setUiLocale, type UiLocale, useTranslation } from "@/i18n";
import { cn } from "@/lib/utils";

type LanguageToggleVariant = "icon" | "menu-action" | "compact-menu-action" | "segmented";

interface LanguageToggleProps {
  className?: string;
  variant?: LanguageToggleVariant;
  onAfterToggle?: () => void;
}

/**
 * Canonical language-toggle widget for switching between English (default) and Vietnamese.
 */
export function LanguageToggle({ className, variant = "icon", onAfterToggle }: LanguageToggleProps) {
  const { i18n, t } = useTranslation();
  const current: UiLocale = i18n.resolvedLanguage === "vi" || i18n.language === "vi" ? "vi" : "en";
  const nextLocale: UiLocale = current === "vi" ? "en" : "vi";
  const label = current === "vi"
    ? t("language.switchToEnglish", { defaultValue: "Language: Tiếng Việt (Switch to English)" })
    : t("language.switchToVietnamese", { defaultValue: "Language: English (Switch to Tiếng Việt)" });
  const shortText = current === "vi" ? "VI" : "EN";

  function handleToggle() {
    setUiLocale(nextLocale);
    onAfterToggle?.();
  }

  function handleSelect(locale: UiLocale) {
    if (locale !== current) {
      setUiLocale(locale);
    }
    onAfterToggle?.();
  }

  if (variant === "segmented") {
    return (
      <div className={cn("inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5", className)}>
        {(["en", "vi"] as const).map((locale) => {
          const active = current === locale;
          return (
            <button
              key={locale}
              type="button"
              onClick={() => handleSelect(locale)}
              className={cn(
                "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                active
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              aria-pressed={active}
            >
              {locale === "en" ? "English" : "Tiếng Việt"}
            </button>
          );
        })}
      </div>
    );
  }

  if (variant === "compact-menu-action") {
    return (
      <div
        className={cn(
          "flex h-(--profile-popover-row-height) w-full items-center gap-(--profile-popover-row-gap) rounded-lg px-2.5 text-left text-(length:--text-compact) font-medium leading-(--profile-popover-label-line-height) text-foreground transition-colors hover:bg-accent",
          className,
        )}
      >
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
          <Globe className="size-4" />
        </span>
        <span className="min-w-0 flex-1 truncate">{t("language.label", { defaultValue: "Language" })}</span>
        <span className="shrink-0 text-xs font-normal text-muted-foreground">{shortText}</span>
        <ToggleSwitch
          checked={current === "vi"}
          onCheckedChange={(checked) => handleSelect(checked ? "vi" : "en")}
          aria-label={label}
        />
      </div>
    );
  }

  if (variant === "menu-action") {
    return (
      <div
        className={cn(
          "flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-colors hover:bg-accent/60",
          className,
        )}
      >
        <span className="rounded-lg border border-border bg-background/70 p-2 text-muted-foreground">
          <Globe className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-foreground">
            {t("language.label", { defaultValue: "Language" })} ({current === "vi" ? "Tiếng Việt" : "English"})
          </span>
          <span className="block text-xs text-muted-foreground">
            {t("language.menuDescription", { defaultValue: "Switch interface language between English and Tiếng Việt." })}
          </span>
        </span>
        <ToggleSwitch
          checked={current === "vi"}
          onCheckedChange={(checked) => handleSelect(checked ? "vi" : "en")}
          aria-label={label}
        />
      </div>
    );
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("h-8 gap-1.5 px-2 text-xs font-medium text-muted-foreground hover:text-foreground", className)}
      onClick={handleToggle}
      aria-label={label}
      title={label}
    >
      <Globe className="h-3.5 w-3.5" />
      <span>{shortText}</span>
    </Button>
  );
}
