import * as z from "zod/mini";

const num = (min: number, max: number) =>
  z.number().check(z.minimum(min), z.maximum(max));
const int = (min: number, max: number) =>
  z.int().check(z.minimum(min), z.maximum(max));

export const inkToolSchema = z.enum([
  "pen",
  "pencil",
  "marker",
  "eraser",
  "line",
  "arrow",
  "rectangle",
  "ellipse",
]);

export const inkBackgroundSchema = z.enum([
  "white",
  "dark",
  "dots",
  "grid",
  "lines",
]);

export const inkPointSchema = z.object({
  x: num(0, 8192),
  y: num(0, 8192),
  pressure: num(0, 1),
});

export const inkStrokeSchema = z.object({
  id: z.uuid(),

  tool: inkToolSchema,

  color: z.string().check(z.regex(
    /^#[0-9a-fA-F]{6}$/,
  )),

  size: num(1, 100),

  points: z.array(inkPointSchema)
    .check(z.minLength(1), z.maxLength(20000)),
});

export const inkDocumentSchema = z.object({
  version: z.literal(1),

  id: z.uuid(),

  width: int(1, 4096),

  height: int(1, 4096),

  background: inkBackgroundSchema,

  strokes: z.array(inkStrokeSchema)
    .check(z.maxLength(2000)),
}).check(z.superRefine((doc, ctx) => {
  let points = 0;

  for (const stroke of doc.strokes) {
    points += stroke.points.length;

    for (const point of stroke.points) {
      if (
        point.x > doc.width ||
        point.y > doc.height
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "Координаты выходят за границы холста.",
        });

        return;
      }
    }
  }

  if (points > 200000) {
    ctx.addIssue({
      code: "custom",
      message: "Рисунок слишком сложный.",
    });
  }

  if (doc.width * doc.height > 8_000_000) {
    ctx.addIssue({
      code: "custom",
      message: "Слишком большой холст.",
    });
  }
}));

export type InkTool =
  z.output<typeof inkToolSchema>;

export type InkBackground =
  z.output<typeof inkBackgroundSchema>;

export type InkPoint =
  z.output<typeof inkPointSchema>;

export type InkStroke =
  z.output<typeof inkStrokeSchema>;

export type InkDocument =
  z.output<typeof inkDocumentSchema>;

export const INK_COLORS = [
  "#18181b",
  "#ffffff",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#06b6d4",
  "#3b82f6",
  "#8b5cf6",
  "#ec4899",
  "#78716c",
] as const;

export function createInkDocument(
  width = 1100,
  height = 1400,
): InkDocument {
  return inkDocumentSchema.parse({
    version: 1,

    id: crypto.randomUUID(),

    width,
    height,

    background: "white",

    strokes: [],
  });
}
