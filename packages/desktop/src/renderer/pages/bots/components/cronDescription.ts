/**
 * @license
 * Copyright (c) 2026 Timur Inal
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import type { TFunction } from 'i18next';

const DEFAULT_LOCALE = 'en-US';
const isNumberField = (value: string): boolean => /^\d+$/.test(value);
const padTwo = (value: string): string => value.padStart(2, '0');

const weekdayName = (dow: string, locale: string): string => {
  const day = dow === '7' ? 0 : Number(dow);
  // 2026-01-04 is a Sunday; offset by day index to get a stable weekday label.
  const date = new Date(Date.UTC(2026, 0, 4 + day));
  try {
    return new Intl.DateTimeFormat(locale || DEFAULT_LOCALE, { weekday: 'long', timeZone: 'UTC' }).format(date);
  } catch {
    return new Intl.DateTimeFormat(DEFAULT_LOCALE, { weekday: 'long', timeZone: 'UTC' }).format(date);
  }
};

/**
 * Produce a short localized description for common 5-field cron expressions.
 * Falls back to the raw expression when the pattern is not recognized.
 */
export function describeCron(cronExpr: string, t: TFunction, locale?: string): string {
  const parts = cronExpr.trim().split(/\s+/);
  if (parts.length !== 5) return cronExpr;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const isWildcardDay = dayOfMonth === '*' && month === '*';
  const resolvedLocale = locale || DEFAULT_LOCALE;

  if (minute === '*' && hour === '*' && isWildcardDay && dayOfWeek === '*') {
    return t('bots.schedules.cron.everyMinute');
  }

  const everyMinutes = /^\*\/(\d+)$/.exec(minute);
  if (everyMinutes && hour === '*' && isWildcardDay && dayOfWeek === '*') {
    return t('bots.schedules.cron.everyMinutes', { count: Number(everyMinutes[1]) });
  }

  if (isNumberField(minute) && hour === '*' && isWildcardDay && dayOfWeek === '*') {
    return t('bots.schedules.cron.hourly');
  }

  if (isNumberField(minute) && isNumberField(hour) && isWildcardDay) {
    const time = `${padTwo(hour)}:${padTwo(minute)}`;
    if (dayOfWeek === '*') {
      return t('bots.schedules.cron.daily', { time });
    }
    if (dayOfWeek === '1-5') {
      return t('bots.schedules.cron.weekdays', { time });
    }
    if (dayOfWeek === '0-6' || dayOfWeek === '1-7') {
      return t('bots.schedules.cron.daily', { time });
    }
    if (dayOfWeek === '0' || dayOfWeek === '7' || (isNumberField(dayOfWeek) && Number(dayOfWeek) <= 6)) {
      return t('bots.schedules.cron.weekly', { day: weekdayName(dayOfWeek, resolvedLocale), time });
    }
  }

  return cronExpr;
}
