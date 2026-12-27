import { supabase } from "@/integrations/supabase/client";

export type SavedPlanMeta = {
  id: string;
  name: string;
  patient_name: string | null;
  updated_at: string;
  expires_at: string;
  /** "true" when the plan is kept as a sample (stored inside `data`). */
  is_sample?: string | null;
};

export type SavedPlan = SavedPlanMeta & { data: unknown };

/** All plans (kept indefinitely — see the saved_plans_no_expiry migration), newest first. */
export async function listSavedPlans(): Promise<SavedPlanMeta[]> {
  const { data, error } = await supabase
    .from("saved_plans")
    .select("id, name, patient_name, updated_at, expires_at, is_sample:data->>isSample")
    .order("updated_at", { ascending: false })
    .limit(200);
  if (error) throw error;
  return (data ?? []) as unknown as SavedPlanMeta[];
}

export async function loadSavedPlan(id: string): Promise<SavedPlan> {
  const { data, error } = await supabase
    .from("saved_plans")
    .select("id, name, patient_name, updated_at, expires_at, data")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("This plan is no longer available.");
  return data as SavedPlan;
}

export async function createSavedPlan(
  name: string,
  patientName: string,
  data: unknown,
): Promise<string> {
  const { data: row, error } = await supabase
    .from("saved_plans")
    .insert({ name, patient_name: patientName, data: data as never })
    .select("id")
    .single();
  if (error) throw error;
  return row.id as string;
}

export async function updateSavedPlan(
  id: string,
  name: string,
  patientName: string,
  data: unknown,
): Promise<void> {
  // The page snapshot knows nothing about the sample mark, so carry it over.
  const { data: current, error: readError } = await supabase
    .from("saved_plans")
    .select("is_sample:data->>isSample")
    .eq("id", id)
    .maybeSingle();
  if (readError) throw readError;
  if ((current as { is_sample?: string } | null)?.is_sample === "true") {
    data = { ...(data as object), isSample: true };
  }
  // .select() so we can tell when the update silently matched no row (e.g. a
  // row-level-security rule) — that used to look like a successful save.
  const { data: rows, error } = await supabase
    .from("saved_plans")
    .update({ name, patient_name: patientName, data: data as never })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!rows || rows.length === 0) {
    throw new Error("The server did not accept the save (plan not found or no permission).");
  }
}

/** Change only the name of a plan; its content is left as it is. */
export async function renameSavedPlan(id: string, name: string): Promise<void> {
  const { data: rows, error } = await supabase
    .from("saved_plans")
    .update({ name })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!rows || rows.length === 0) {
    throw new Error("The server did not accept the new name (plan not found or no permission).");
  }
}

/** Mark or unmark a plan as a sample; the rest of its content is left as it is. */
export async function setSampleSavedPlan(id: string, isSample: boolean): Promise<void> {
  const plan = await loadSavedPlan(id);
  const { data: rows, error } = await supabase
    .from("saved_plans")
    .update({ data: { ...(plan.data as object), isSample } as never })
    .eq("id", id)
    .select("id");
  if (error) throw error;
  if (!rows || rows.length === 0) {
    throw new Error("The server did not accept the change (plan not found or no permission).");
  }
}

/** Last-updated time (ms) of a cloud plan, or null if it no longer exists. */
export async function getSavedPlanUpdatedAt(id: string): Promise<number | null> {
  const { data, error } = await supabase.from("saved_plans").select("updated_at").eq("id", id).maybeSingle();
  if (error) throw error;
  return data ? new Date(data.updated_at as string).getTime() : null;
}

export async function deleteSavedPlan(id: string): Promise<void> {
  const { error } = await supabase.from("saved_plans").delete().eq("id", id);
  if (error) throw error;
}
