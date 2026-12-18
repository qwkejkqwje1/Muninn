import { z } from "zod";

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
  x: z.number().finite().min(0).max(8192),
  y: z.number().finite().min(0).max(8192),
  pressure: z.number().min(0).max(1),
});

export const inkStrokeSchema = z.object({
  id: z.string().uuid(),

  tool: inkToolSchema,

  color: z.string().regex(
    /^#[0-9a-fA-F]{6}$/,
  ),

  size: z.number().min(1).max(100),

  points: z.array(inkPointSchema)
    .min(1)
    .max(20000),
});

export const inkDocumentSchema = z.object({
  version: z.literal(1),

  id: z.string().uuid(),

  width: z.number()
    .int()
    .min(1)
    .max(4096),

  height: z.number()
    .int()
    .min(1)
    .max(4096),

  background: inkBackgroundSchema,

  strokes: z.array(inkStrokeSchema)
    .max(2000),
}).superRefine((doc, ctx) => {
  let points = 0;

  for (const stroke of doc.strokes) {
    points += stroke.points.length;

    for (const point of stroke.points) {
      if (
        point.x > doc.width ||
        point.y > doc.height
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Координаты выходят за границы холста.",
        });

        return;
      }
    }
  }

  if (points > 200000) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Рисунок слишком сложный.",
    });
  }

  if (doc.width * doc.height > 8_000_000) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Слишком большой холст.",
    });
  }
});

export type InkTool =
  z.infer<typeof inkToolSchema>;

export type InkBackground =
  z.infer<typeof inkBackgroundSchema>;

export type InkPoint =
  z.infer<typeof inkPointSchema>;

export type InkStroke =
  z.infer<typeof inkStrokeSchema>;

export type InkDocument =
  z.infer<typeof inkDocumentSchema>;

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
