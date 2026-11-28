import type { UIAdapterModule } from "../types";
import { buildAgyLocalConfig, parseAgyStdoutLine } from "@paperclipai/adapter-agy-local/ui";
import { AgyLocalConfigFields } from "./config-fields";

export const agyLocalUIAdapter: UIAdapterModule = {
  type: "agy_local",
  label: "Agy CLI",
  parseStdoutLine: parseAgyStdoutLine,
  ConfigFields: AgyLocalConfigFields,
  buildAdapterConfig: buildAgyLocalConfig,
  transcriptPresentation: {
    maxVisibleEntries: 400,
    liveReasoningView: "scrollLog",
  },
};
