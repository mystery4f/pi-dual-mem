/**
 * Dream toolbox facade over the four tool groups; methods take the per-run
 * state explicitly.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { DreamFinishingTools } from "./finishing.js";
import { DreamInvestigationTools } from "./investigation.js";
import { DreamProposalTools } from "./proposals.js";
import type { DreamToolboxContext } from "./tool-state.js";
import { DreamValidationTools } from "./validation.js";

/** Action-group facade over the dream tools; methods take the per-run state explicitly. */
export class DreamToolbox {
  readonly investigation: DreamInvestigationTools;
  readonly proposals: DreamProposalTools;
  readonly validation: DreamValidationTools;
  readonly finishing: DreamFinishingTools;

  constructor(context: DreamToolboxContext) {
    this.investigation = new DreamInvestigationTools(context);
    this.proposals = new DreamProposalTools(context);
    this.validation = new DreamValidationTools(context);
    this.finishing = new DreamFinishingTools(context);
  }
}
