export const KiB = 1024;
export const MiB = 1024 * KiB;
export const GiB = 1024 * MiB;

export const V1_LOGICAL_LIMIT =
  16 * MiB;

export type UsageLevel =
  | "normal"
  | "notice"
  | "warning"
  | "critical"
  | "full";

export interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
  freeBytes: number;
  percent: number;
  level: UsageLevel;
}

export interface CloudStorageStats {
  provider: "kv" | "r2" | "custom";

  activeBytes: number;
  historyBytes: number;
  accountedBytes: number;

  objectCount: number;

  appBudgetBytes: number | null;

  measuredAt: number;
}

export function utf8Bytes(
  value: string,
): number {
  return new TextEncoder()
    .encode(value)
    .byteLength;
}

export function serializedBytes(
  value: unknown,
): number {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    throw new Error(
      "Невозможно вычислить размер данных.",
    );
  }

  return utf8Bytes(serialized);
}

export function formatBytes(
  bytes: number,
): string {
  if (
    !Number.isFinite(bytes) ||
    bytes < 0
  ) {
    return "—";
  }

  const units = [
    "Б",
    "КиБ",
    "МиБ",
    "ГиБ",
    "ТиБ",
  ];

  let value = bytes;
  let unit = 0;

  while (
    value >= 1024 &&
    unit < units.length - 1
  ) {
    value /= 1024;
    unit++;
  }

  const formatted =
    new Intl.NumberFormat("ru-RU", {
      maximumFractionDigits:
        unit === 0 ? 0 : 2,
    }).format(value);

  return `${formatted} ${units[unit]}`;
}

export function calculateUsage(
  usedBytes: number,
  limitBytes: number,
): StorageUsage {
  if (
    !Number.isSafeInteger(usedBytes) ||
    usedBytes < 0 ||
    !Number.isSafeInteger(limitBytes) ||
    limitBytes <= 0
  ) {
    throw new Error(
      "Некорректные параметры хранилища.",
    );
  }

  const percent =
    (usedBytes / limitBytes) * 100;

  let level: UsageLevel = "normal";

  if (percent >= 100) {
    level = "full";
  } else if (percent >= 95) {
    level = "critical";
  } else if (percent >= 85) {
    level = "warning";
  } else if (percent >= 70) {
    level = "notice";
  }

  return {
    usedBytes,
    limitBytes,
    freeBytes: Math.max(
      0,
      limitBytes - usedBytes,
    ),
    percent,
    level,
  };
}

export function getUsageMessage(
  usage: StorageUsage,
): string | null {
  switch (usage.level) {
    case "full":
      return (
        "Хранилище заполнено. " +
        "Освободите место или увеличьте лимит."
      );

    case "critical":
      return (
        "Свободного пространства почти нет."
      );

    case "warning":
      return (
        "Рекомендуется проверить " +
        "крупные вложения."
      );

    case "notice":
      return (
        "Использовано более 70% пространства."
      );

    default:
      return null;
  }
}

export function base64PayloadBytes(
  value: string,
): number {
  const comma = value.indexOf(",");

  const payload =
    value.startsWith("data:") &&
    comma !== -1
      ? value.slice(comma + 1)
      : value;

  if (!payload) {
    return 0;
  }

  if (
    payload.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)
  ) {
    throw new Error(
      "Некорректное изображение Base64.",
    );
  }

  const padding = payload.endsWith("==")
    ? 2
    : payload.endsWith("=")
      ? 1
      : 0;

  return (
    (payload.length * 3) / 4 -
    padding
  );
}
