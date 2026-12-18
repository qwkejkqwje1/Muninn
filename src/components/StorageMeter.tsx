import {
  calculateUsage,
  formatBytes,
  getUsageMessage,
} from "../core/storage-usage";

interface StorageMeterProps {
  usedBytes: number;
  limitBytes: number;
  title?: string;
  description?: string;
  compact?: boolean;
  onManage?: () => void;
}

export function StorageMeter({
  usedBytes,
  limitBytes,
  title = "Облачное хранилище",
  description,
  compact = false,
  onManage,
}: StorageMeterProps) {
  const usage = calculateUsage(
    usedBytes,
    limitBytes,
  );

  const percent =
    new Intl.NumberFormat("ru-RU", {
      maximumFractionDigits: 1,
    }).format(usage.percent);

  const message = getUsageMessage(usage);

  return (
    <section
      className={
        compact
          ? "storage-meter is-compact"
          : "storage-meter"
      }
      data-level={usage.level}
      aria-label={title}
    >
      <div className="storage-meter__header">
        <strong>{title}</strong>

        <span>{percent}%</span>
      </div>

      <div
        className="storage-meter__track"
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={
          Math.min(usage.percent, 100)
        }
        aria-valuetext={
          `${formatBytes(usedBytes)} из ` +
          formatBytes(limitBytes)
        }
      >
        <div
          className="storage-meter__fill"
          style={{
            width:
              `${Math.min(
                usage.percent,
                100,
              )}%`,
          }}
        />
      </div>

      <div className="storage-meter__sizes">
        <span>
          {formatBytes(usedBytes)}
          {" из "}
          {formatBytes(limitBytes)}
        </span>
      </div>

      {!compact && (
        <div className="storage-meter__free">
          Свободно:{" "}
          {formatBytes(usage.freeBytes)}
        </div>
      )}

      {description && (
        <p className="storage-meter__description">
          {description}
        </p>
      )}

      {message && (
        <p
          className="storage-meter__warning"
          role="status"
        >
          {message}
        </p>
      )}

      {onManage && (
        <button
          type="button"
          className="storage-meter__manage"
          onClick={onManage}
        >
          Управление хранилищем →
        </button>
      )}
    </section>
  );
}
