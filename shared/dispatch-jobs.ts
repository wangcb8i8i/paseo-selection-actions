import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { dispatchResultSchema } from "./dispatch";

/** One completed dispatch job, kept for the parent conversation's inbox. */
export const dispatchJobSchema = dispatchResultSchema.extend({
  parentAgentId: z.string().min(1),
});
export type DispatchJob = z.infer<typeof dispatchJobSchema>;

export const listDispatchJobs = defineRpc({
  name: "selection-actions.dispatch.jobs.list",
  input: z.object({}),
  output: z.object({ jobs: z.array(dispatchJobSchema) }),
});

export const deleteDispatchJobs = defineRpc({
  name: "selection-actions.dispatch.jobs.delete",
  input: z.object({ jobIds: z.array(z.string().min(1)).min(1) }),
  output: z.object({}),
});

export const dispatchJobsSubscription = defineSubscription({
  name: "selection-actions.dispatch.jobs.subscribe",
  input: z.object({}),
  event: z.object({ jobs: z.array(dispatchJobSchema) }),
});
