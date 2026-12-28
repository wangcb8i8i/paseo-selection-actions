import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { endpointSchema } from "./settings";

export const testEndpointRpc = defineRpc({
  name: "selection-actions.test-endpoint",
  input: z.object({ endpoint: endpointSchema }),
  output: z.object({
    ms: z.number().int().nonnegative(),
    sample: z.string(),
  }),
});

export type TestEndpointInput = z.infer<typeof testEndpointRpc.input>;
export type TestEndpointOutput = z.infer<typeof testEndpointRpc.output>;
