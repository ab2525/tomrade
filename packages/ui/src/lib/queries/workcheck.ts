import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { WorkcheckConfig } from "@tomradex/workcheck";
import { invoke, subscribe } from "../api";
import { keys } from "./keys";

/** Errors (the plugin is off) come back as a failed query. */
export function useWorkcheck(projectId: string) {
  const qc = useQueryClient();
  useEffect(() => subscribe("workcheck.changed", (id) => id === projectId && void qc.invalidateQueries({ queryKey: keys.workcheck.one(projectId) })), [projectId, qc]);
  return useQuery({ queryKey: keys.workcheck.one(projectId), queryFn: () => invoke("workcheck.get", projectId), retry: false });
}

export function useWorkcheckActions(projectId: string) {
  const qc = useQueryClient();
  const put = (view: unknown) => qc.setQueryData(keys.workcheck.one(projectId), view);
  return {
    set: useMutation({ mutationFn: (input: WorkcheckConfig) => invoke("workcheck.set", projectId, input), onSuccess: put }),
    run: useMutation({ mutationFn: () => invoke("workcheck.run", projectId), onSuccess: put })
  };
}
