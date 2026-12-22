import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { DCView } from "@/draft/runtime";
import template from "@/draft/template";
import Logic from "@/draft/logic";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [{ title: "Dr. Care Implant Clinic — Treatment Plan" }],
  }),
  component: DraftPage,
});

function DraftPage() {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return null;
  return <DCView template={template} Logic={Logic} />;
}
