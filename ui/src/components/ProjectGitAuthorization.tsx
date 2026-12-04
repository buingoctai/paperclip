import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Project } from "@paperclipai/shared";
import { projectsApi } from "@/api/projects";
import { Button } from "./ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ANALYTICS_MASK_CLASS } from "@/lib/analytics/privacy";
import { cn } from "@/lib/utils";
import { useTranslation } from "@/i18n";

export function ProjectGitAuthorization({ project }: { project: Project }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = ["project-git-authorization", project.companyId, project.id];
  const authorization = useQuery({
    queryKey: key,
    queryFn: () => projectsApi.gitAuthorization(project.id),
  });
  const [selected, setSelected] = useState<string>("");
  const save = useMutation({
    mutationFn: (grantId: string | null) => projectsApi.setGitAuthorization(project.id, grantId),
    onSuccess: (data) => {
      client.setQueryData(key, data);
      setSelected("");
    },
  });
  const data = authorization.data;
  return (
    <section aria-label={t("projects.githubAuthTitle")} className="flex flex-col gap-3 py-4">
      <h3 className="text-sm font-medium">{t("projects.githubAuthTitle")}</h3>
      <p className="text-sm text-muted-foreground">
        {t("projects.githubAuthDesc")}
      </p>
      {data?.grantId && (
        <p role="status" className={cn("text-sm", ANALYTICS_MASK_CLASS)}>
          {t("projects.authorized")}{" "}
          {data.options.find((option) => option.grantId === data.grantId)?.login ??
            "selected grant (unavailable or owned by another member)"}
        </p>
      )}
      {data && (
        <div className="flex flex-wrap gap-2">
          <Select value={selected} onValueChange={setSelected} disabled={save.isPending}>
            <SelectTrigger aria-label={t("projects.githubAuthTitle")} className={ANALYTICS_MASK_CLASS}>
              <SelectValue placeholder={t("projects.selectGithubAccount")} />
            </SelectTrigger>
            <SelectContent>
              {data.options.map((option) => (
                <SelectItem key={option.grantId} value={option.grantId} className={ANALYTICS_MASK_CLASS}>
                  {option.login} · {option.connectionName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button disabled={!selected || save.isPending} onClick={() => save.mutate(selected)}>
            {t("projects.authorizeProject")}
          </Button>
          {data.grantId && (
            <Button variant="outline" disabled={save.isPending} onClick={() => save.mutate(null)}>
              Revoke authorization
            </Button>
          )}
        </div>
      )}
      {data && !data.options.length && (
        <p className="text-sm text-muted-foreground">
          Connect your GitHub account and install the Connector for this company to authorize it.
        </p>
      )}
      {(authorization.error || save.error) && (
        <p role="alert" className="text-sm text-destructive">
          {(authorization.error || save.error)?.message}
        </p>
      )}
    </section>
  );
}
