"use client";
import { useTransition } from "react";
import { useLocale } from "next-intl";
import { useRouter } from "next/navigation";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@kqa/ui/components/select";
import { setLocale } from "./actions";
import { isLocale, locales, localeNames } from "./config";
export function LanguageSelect() {
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Select
      value={locale}
      disabled={pending}
      onValueChange={(value) => {
        if (!isLocale(value)) return;
        startTransition(async () => {
          await setLocale(value);
          router.refresh();
        });
      }}
    >
      <SelectTrigger aria-label="Language / 语言 / 言語" className="bg-background">
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="end">
        {locales.map((value) => (
          <SelectItem key={value} value={value}>
            {localeNames[value]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
