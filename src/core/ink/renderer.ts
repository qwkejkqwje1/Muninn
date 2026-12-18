import type {
  InkDocument,
  InkStroke,
  InkPoint,
} from "./types";

function drawBackground(
  ctx: CanvasRenderingContext2D,
  doc: InkDocument,
) {
  const {
    width,
    height,
    background,
  } = doc;

  ctx.save();

  ctx.fillStyle =
    background === "dark"
      ? "#18181b"
      : "#ffffff";

  ctx.fillRect(0, 0, width, height);

  const spacing = 32;

  ctx.lineWidth = 1;
  ctx.strokeStyle = "#dce3ec";
  ctx.fillStyle = "#cbd5e1";

  if (background === "dots") {
    for (
      let y = spacing;
      y < height;
      y += spacing
    ) {
      for (
        let x = spacing;
        x < width;
        x += spacing
      ) {
        ctx.beginPath();
        ctx.arc(x, y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  if (
    background === "grid" ||
    background === "lines"
  ) {
    ctx.beginPath();

    for (
      let y = spacing;
      y < height;
      y += spacing
    ) {
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }

    if (background === "grid") {
      for (
        let x = spacing;
        x < width;
        x += spacing
      ) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
      }
    }

    ctx.stroke();
  }

  ctx.restore();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  start: InkPoint,
  end: InkPoint,
  size: number,
) {
  const angle = Math.atan2(
    end.y - start.y,
    end.x - start.x,
  );

  const length = Math.max(
    14,
    size * 3.5,
  );

  ctx.beginPath();

  ctx.moveTo(start.x, start.y);
  ctx.lineTo(end.x, end.y);

  ctx.moveTo(end.x, end.y);

  ctx.lineTo(
    end.x -
      length * Math.cos(angle - Math.PI / 6),

    end.y -
      length * Math.sin(angle - Math.PI / 6),
  );

  ctx.moveTo(end.x, end.y);

  ctx.lineTo(
    end.x -
      length * Math.cos(angle + Math.PI / 6),

    end.y -
      length * Math.sin(angle + Math.PI / 6),
  );

  ctx.stroke();
}

export function drawStroke(
  ctx: CanvasRenderingContext2D,
  stroke: InkStroke,
) {
  const {
    tool,
    color,
    size,
    points,
  } = stroke;

  if (points.length === 0) {
    return;
  }

  const first = points[0];
  const last = points[points.length - 1];

  ctx.save();

  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  ctx.strokeStyle = color;
  ctx.fillStyle = color;

  ctx.lineWidth = size;

  if (tool === "eraser") {
    ctx.globalCompositeOperation =
      "destination-out";

    ctx.lineWidth = size * 2;
  }

  if (tool === "marker") {
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = size * 3;
  }

  if (tool === "pencil") {
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = size * 0.7;
  }

  if (tool === "line") {
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    ctx.lineTo(last.x, last.y);
    ctx.stroke();

    ctx.restore();
    return;
  }

  if (tool === "arrow") {
    drawArrow(ctx, first, last, size);

    ctx.restore();
    return;
  }

  if (tool === "rectangle") {
    ctx.strokeRect(
      first.x,
      first.y,
      last.x - first.x,
      last.y - first.y,
    );

    ctx.restore();
    return;
  }

  if (tool === "ellipse") {
    const rx = Math.abs(last.x - first.x) / 2;
    const ry = Math.abs(last.y - first.y) / 2;

    if (rx > 0 && ry > 0) {
      ctx.beginPath();

      ctx.ellipse(
        (first.x + last.x) / 2,
        (first.y + last.y) / 2,
        rx,
        ry,
        0,
        0,
        Math.PI * 2,
      );

      ctx.stroke();
    }

    ctx.restore();
    return;
  }

  if (points.length === 1) {
    ctx.beginPath();

    ctx.arc(
      first.x,
      first.y,
      ctx.lineWidth / 2,
      0,
      Math.PI * 2,
    );

    ctx.fill();

    ctx.restore();
    return;
  }

  if (tool === "pen") {
    for (
      let index = 1;
      index < points.length;
      index++
    ) {
      const previous = points[index - 1];
      const current = points[index];

      const pressure = (
        previous.pressure +
        current.pressure
      ) / 2;

      ctx.lineWidth = Math.max(
        0.8,
        size * (0.35 + pressure * 1.3),
      );

      ctx.beginPath();

      ctx.moveTo(previous.x, previous.y);
      ctx.lineTo(current.x, current.y);

      ctx.stroke();
    }
  } else {
    ctx.beginPath();

    ctx.moveTo(first.x, first.y);

    for (
      let index = 1;
      index < points.length - 1;
      index++
    ) {
      const current = points[index];
      const next = points[index + 1];

      ctx.quadraticCurveTo(
        current.x,
        current.y,
        (current.x + next.x) / 2,
        (current.y + next.y) / 2,
      );
    }

    ctx.lineTo(last.x, last.y);

    ctx.stroke();
  }

  ctx.restore();
}

export function renderInk(
  canvas: HTMLCanvasElement,
  layer: HTMLCanvasElement,
  doc: InkDocument,
  activeStroke?: InkStroke | null,
  baseImage?: CanvasImageSource,
) {
  const context = canvas.getContext("2d");
  const layerContext = layer.getContext("2d");

  if (!context || !layerContext) {
    throw new Error(
      "Canvas не поддерживается.",
    );
  }

  if (
    canvas.width !== doc.width ||
    canvas.height !== doc.height
  ) {
    canvas.width = doc.width;
    canvas.height = doc.height;
  }

  if (
    layer.width !== doc.width ||
    layer.height !== doc.height
  ) {
    layer.width = doc.width;
    layer.height = doc.height;
  }

  context.clearRect(
    0,
    0,
    doc.width,
    doc.height,
  );

  layerContext.clearRect(
    0,
    0,
    doc.width,
    doc.height,
  );

  drawBackground(context, doc);

  if (baseImage) {
    context.drawImage(
      baseImage,
      0,
      0,
      doc.width,
      doc.height,
    );
  }

  for (const stroke of doc.strokes) {
    drawStroke(layerContext, stroke);
  }

  if (activeStroke) {
    drawStroke(layerContext, activeStroke);
  }

  context.drawImage(layer, 0, 0);
}

export function exportInkPng(
  canvas: HTMLCanvasElement,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) {
          reject(
            new Error(
              "Не удалось сохранить рисунок.",
            ),
          );

          return;
        }

        resolve(blob);
      },
      "image/png",
    );
  });
}
