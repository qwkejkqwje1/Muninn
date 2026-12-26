import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import type {
  PointerEvent as ReactPointerEvent,
} from "react";

import {
  createInkDocument,
  inkDocumentSchema,
  INK_COLORS,
} from "../../core/ink/types";

import type {
  InkDocument,
  InkTool,
  InkStroke,
  InkPoint,
  InkBackground,
} from "../../core/ink/types";

import {
  renderInk,
  exportInkPng,
} from "../../core/ink/renderer";

import "./ink.css";
import { confirmDialog } from "../ConfirmDialog";

interface InkEditorProps {
  initial?: InkDocument;

  baseImage?: ImageBitmap;

  onSave: (
    document: InkDocument,
    preview: Blob,
  ) => Promise<void>;

  onClose: () => void;
}

const TOOLS: {
  id: InkTool;
  title: string;
  icon: string;
}[] = [
  { id: "pen", title: "Ручка", icon: "✎" },
  { id: "pencil", title: "Карандаш", icon: "✐" },
  { id: "marker", title: "Маркер", icon: "▰" },
  { id: "eraser", title: "Ластик", icon: "◇" },
  { id: "line", title: "Линия", icon: "╱" },
  { id: "arrow", title: "Стрелка", icon: "↗" },
  { id: "rectangle", title: "Рамка", icon: "□" },
  { id: "ellipse", title: "Эллипс", icon: "○" },
];

function createInitialDocument(
  initial?: InkDocument,
  image?: ImageBitmap,
): InkDocument {
  if (initial) {
    return inkDocumentSchema.parse(initial);
  }

  if (!image) {
    return createInkDocument();
  }

  const scale = Math.min(
    1,
    2048 / Math.max(image.width, image.height),
  );

  return createInkDocument(
    Math.max(1, Math.round(image.width * scale)),
    Math.max(1, Math.round(image.height * scale)),
  );
}

export function InkEditor({
  initial,
  baseImage,
  onSave,
  onClose,
}: InkEditorProps) {
  const [doc, setDoc] = useState(
    () => createInitialDocument(
      initial,
      baseImage,
    ),
  );

  const [tool, setTool] =
    useState<InkTool>("pen");

  const [color, setColor] =
    useState("#18181b");

  const [size, setSize] =
    useState(5);

  const [penOnly, setPenOnly] =
    useState(false);

  const [redo, setRedo] =
    useState<InkStroke[]>([]);

  const [dirty, setDirty] =
    useState(false);

  const [saving, setSaving] =
    useState(false);

  const [error, setError] =
    useState("");

  const canvasRef =
    useRef<HTMLCanvasElement>(null);

  const layerRef =
    useRef<HTMLCanvasElement | null>(null);

  const activeRef =
    useRef<InkStroke | null>(null);

  const pointerRef =
    useRef<number | null>(null);

  const frameRef =
    useRef<number | null>(null);

  const savingRef = useRef(false);

  const paint = useCallback(() => {
    const canvas = canvasRef.current;

    if (!canvas) {
      return;
    }

    if (!layerRef.current) {
      layerRef.current =
        document.createElement("canvas");
    }

    renderInk(
      canvas,
      layerRef.current,
      doc,
      activeRef.current,
      baseImage,
    );
  }, [doc, baseImage]);

  useEffect(() => {
    paint();

    return () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(
          frameRef.current,
        );

        frameRef.current = null;
      }
    };
  }, [paint]);

  function requestPaint() {
    if (frameRef.current !== null) {
      return;
    }

    frameRef.current =
      requestAnimationFrame(() => {
        frameRef.current = null;
        paint();
      });
  }

  function pointFromEvent(
    event: ReactPointerEvent<HTMLCanvasElement>,
  ): InkPoint {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();

    const x = (
      (event.clientX - rect.left) /
      Math.max(rect.width, 1)
    ) * canvas.width;

    const y = (
      (event.clientY - rect.top) /
      Math.max(rect.height, 1)
    ) * canvas.height;

    return {
      x: Math.min(
        canvas.width,
        Math.max(0, Math.round(x * 10) / 10),
      ),

      y: Math.min(
        canvas.height,
        Math.max(0, Math.round(y * 10) / 10),
      ),

      pressure:
        event.pointerType === "pen" &&
        event.pressure > 0
          ? Math.round(event.pressure * 100) / 100
          : 0.5,
    };
  }

  function pointerDown(
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) {
    if (
      savingRef.current ||
      activeRef.current ||
      event.button !== 0
    ) {
      return;
    }

    if (
      penOnly &&
      event.pointerType !== "pen"
    ) {
      return;
    }

    if (doc.strokes.length >= 2000) {
      setError(
        "Достигнут лимит элементов рисунка.",
      );

      return;
    }

    event.preventDefault();

    event.currentTarget.setPointerCapture(
      event.pointerId,
    );

    pointerRef.current = event.pointerId;

    activeRef.current = {
      id: crypto.randomUUID(),
      tool,
      color,
      size,
      points: [pointFromEvent(event)],
    };

    setError("");
    setDirty(true);

    requestPaint();
  }

  function pointerMove(
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) {
    const stroke = activeRef.current;

    if (
      !stroke ||
      pointerRef.current !== event.pointerId
    ) {
      return;
    }

    event.preventDefault();

    const point = pointFromEvent(event);

    if (
      stroke.tool === "line" ||
      stroke.tool === "arrow" ||
      stroke.tool === "rectangle" ||
      stroke.tool === "ellipse"
    ) {
      stroke.points = [
        stroke.points[0],
        point,
      ];
    } else {
      const last =
        stroke.points[stroke.points.length - 1];

      const distance = Math.hypot(
        point.x - last.x,
        point.y - last.y,
      );

      if (
        distance >= 0.8 &&
        stroke.points.length < 20000
      ) {
        stroke.points.push(point);
      }
    }

    requestPaint();
  }

  function pointerUp(
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) {
    if (
      event.pointerId !== pointerRef.current ||
      !activeRef.current
    ) {
      return;
    }

    pointerMove(event);

    const stroke = activeRef.current;

    activeRef.current = null;
    pointerRef.current = null;

    const totalPoints = doc.strokes.reduce(
      (sum, item) => sum + item.points.length,
      0,
    );

    if (
      totalPoints + stroke.points.length >
      200000
    ) {
      setError(
        "Рисунок слишком сложный. " +
        "Сохраните его и создайте новый.",
      );

      paint();
      return;
    }

    setDoc(previous => ({
      ...previous,

      strokes: [
        ...previous.strokes,
        stroke,
      ],
    }));

    setRedo([]);
    setDirty(true);

    if (
      event.currentTarget.hasPointerCapture(
        event.pointerId,
      )
    ) {
      event.currentTarget.releasePointerCapture(
        event.pointerId,
      );
    }
  }

  function pointerCancel(
    event: ReactPointerEvent<HTMLCanvasElement>,
  ) {
    if (
      event.pointerId !== pointerRef.current
    ) {
      return;
    }

    activeRef.current = null;
    pointerRef.current = null;

    paint();
  }

  function undo() {
    if (
      activeRef.current ||
      saving ||
      doc.strokes.length === 0
    ) {
      return;
    }

    const stroke =
      doc.strokes[doc.strokes.length - 1];

    setRedo(previous => [
      ...previous,
      stroke,
    ]);

    setDoc(previous => ({
      ...previous,

      strokes:
        previous.strokes.slice(0, -1),
    }));

    setDirty(true);
  }

  function redoStroke() {
    if (
      activeRef.current ||
      saving ||
      redo.length === 0
    ) {
      return;
    }

    const stroke = redo[redo.length - 1];

    setRedo(previous =>
      previous.slice(0, -1),
    );

    setDoc(previous => ({
      ...previous,

      strokes: [
        ...previous.strokes,
        stroke,
      ],
    }));

    setDirty(true);
  }

  async function clearDrawing() {
    if (
      saving ||
      activeRef.current ||
      !doc.strokes.length
    ) {
      return;
    }

    const confirmed = await confirmDialog({
      title: "Очистить рисунок",
      message: "Очистить весь рисунок? Штрихи можно вернуть кнопкой повтора, пока редактор открыт.",
      confirmLabel: "Очистить",
      danger: true,
    });

    if (!confirmed) {
      return;
    }

    setRedo([...doc.strokes].reverse());

    setDoc(previous => ({
      ...previous,
      strokes: [],
    }));

    setDirty(true);
  }

  async function closeEditor() {
    if (saving || activeRef.current) {
      return;
    }

    if (
      dirty &&
      !(await confirmDialog({
        title: "Закрыть без сохранения",
        message: "Закрыть без сохранения рисунка? Изменения будут потеряны.",
        confirmLabel: "Закрыть без сохранения",
        danger: true,
      }))
    ) {
      return;
    }

    onClose();
  }

  async function saveDrawing() {
    if (
      savingRef.current ||
      activeRef.current
    ) {
      return;
    }

    const canvas = canvasRef.current;

    if (!canvas) {
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setError("");

    try {
      const validDocument =
        inkDocumentSchema.parse(doc);

      paint();

      const png = await exportInkPng(canvas);

      await onSave(validDocument, png);

      setDirty(false);
      onClose();
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Ошибка сохранения рисунка.",
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div
      className="ink-editor"
      role="dialog"
      aria-modal="true"
      aria-label="Рисование"
      data-disable-image-paste
    >
      <header className="ink-header">
        <button
          type="button"
          onClick={() => void closeEditor()}
          disabled={saving}
        >
          ← Назад
        </button>

        <strong>Muninn Ink</strong>

        <button
          type="button"
          className="ink-save"
          onClick={() => void saveDrawing()}
          disabled={saving}
        >
          {saving ? "Сохранение…" : "Готово"}
        </button>
      </header>

      <div className="ink-toolbar">
        {TOOLS.map(item => (
          <button
            key={item.id}
            type="button"
            title={item.title}
            aria-label={item.title}
            aria-pressed={tool === item.id}
            onClick={() => setTool(item.id)}
          >
            <span>{item.icon}</span>
            <small>{item.title}</small>
          </button>
        ))}
      </div>

      <div className="ink-workspace">
        <canvas
          ref={canvasRef}
          width={doc.width}
          height={doc.height}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerUp}
          onPointerCancel={pointerCancel}
          onLostPointerCapture={pointerCancel}
          className="ink-canvas"
          aria-label="Холст для рисования"
        />
      </div>

      {error && (
        <div className="ink-error" role="alert">
          {error}
        </div>
      )}

      <div className="ink-controls">
        <div className="ink-colors">
          {INK_COLORS.map(value => (
            <button
              key={value}
              type="button"
              aria-label={`Цвет ${value}`}
              aria-pressed={color === value}
              style={{
                backgroundColor: value,
              }}
              onClick={() => setColor(value)}
            />
          ))}

          <input
            type="color"
            value={color}
            aria-label="Свой цвет"
            onChange={event =>
              setColor(event.target.value)
            }
          />
        </div>

        <div className="ink-options">
          <label>
            Толщина: {size}

            <input
              type="range"
              min="1"
              max="40"
              value={size}
              onChange={event =>
                setSize(Number(event.target.value))
              }
            />
          </label>

          {!baseImage && (
            <select
              value={doc.background}
              aria-label="Фон"
              disabled={saving}
              onChange={event => {
                const background =
                  event.target.value as InkBackground;

                setDoc(previous => ({
                  ...previous,
                  background,
                }));

                if (
                  background === "dark" &&
                  color === "#18181b"
                ) {
                  setColor("#ffffff");
                }

                setDirty(true);
              }}
            >
              <option value="white">Белый</option>
              <option value="dark">Тёмный</option>
              <option value="dots">Точки</option>
              <option value="grid">Клетка</option>
              <option value="lines">Линии</option>
            </select>
          )}

          <label>
            <input
              type="checkbox"
              checked={penOnly}
              onChange={event =>
                setPenOnly(event.target.checked)
              }
            />

            Только стилус
          </label>
        </div>

        <div className="ink-history">
          <button
            type="button"
            onClick={undo}
            disabled={!doc.strokes.length || saving}
          >
            ↶ Отменить
          </button>

          <button
            type="button"
            onClick={redoStroke}
            disabled={!redo.length || saving}
          >
            ↷ Вернуть
          </button>

          <button
            type="button"
            onClick={() => void clearDrawing()}
            disabled={!doc.strokes.length || saving}
          >
            Очистить
          </button>
        </div>
      </div>
    </div>
  );
}
