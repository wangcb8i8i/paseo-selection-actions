import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { selectionUnitSchema } from "./selection";

export { chatAnchorSchema, fileAnchorSchema } from "./selection";
export type { ChatAnchor, FileAnchor } from "./selection";

/** A selection unit with the user's comment on it. */
export const annotationSchema = selectionUnitSchema.extend({
  comment: z.string(),
  /**
   * Only waiting annotations exist; "sent" is read from files earlier
   * versions wrote and is dropped when the file is loaded.
   */
  status: z.enum(["pending", "sent"]),
});

export type Annotation = z.infer<typeof annotationSchema>;

export const listAnnotations = defineRpc({
  name: "selection-actions.list",
  input: z.object({}),
  output: z.object({ annotations: z.array(annotationSchema) }),
});

export const saveAnnotations = defineRpc({
  name: "selection-actions.save",
  input: z.object({ annotations: z.array(annotationSchema).min(1) }),
  output: z.object({}),
});

export const removeAnnotations = defineRpc({
  name: "selection-actions.remove",
  input: z.object({ ids: z.array(z.string().min(1)).min(1) }),
  output: z.object({}),
});
