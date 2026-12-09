import { describe, expect, it } from 'vitest';

import { UPDATE_CLI_ONLY_OPTIONS, UPDATE_FORM_OPTIONS, UPDATE_STEPS } from '@marinoscar/platform-contract/software-update';

import { UPDATE_TOGGLES } from '../../tui/screens/deploy/flags-model.js';
import { UPDATE_STEP_IDS } from '../steps/registry.js';
import { buildUpdateSteps } from '../update.js';

describe('the software-update contract against the CLI', () => {
  it("lists exactly the CLI's update step ids, in order", () => {
    expect(UPDATE_STEPS.map((step) => step.id)).toEqual([...UPDATE_STEP_IDS]);
  });

  it('titles every step as buildUpdateSteps() does', () => {
    expect(UPDATE_STEPS).toEqual(buildUpdateSteps().map(({ id, title }) => ({ id, title })));
  });

  it('only offers options the terminal UI offers, plus skipRenewal, skipOAuthCheck and maintenance', () => {
    const toggles = new Map(UPDATE_TOGGLES.map((toggle) => [toggle.option, toggle]));
    const exempt = new Set(['skipRenewal', 'skipOAuthCheck', 'maintenance']);
    for (const option of UPDATE_FORM_OPTIONS) {
      const toggle = toggles.get(option.option);
      if (toggle === undefined) {
        expect(exempt.has(option.option), `${option.option} is not an UPDATE_TOGGLES option`).toBe(true);
        continue;
      }
      expect({ flag: option.flag, label: option.label, help: option.help }).toEqual({
        flag: toggle.flag,
        label: toggle.label,
        help: toggle.help,
      });
    }
  });

  it('copies the labels of the exempt three too, where the terminal UI has them', () => {
    for (const toggle of UPDATE_TOGGLES) {
      const option = UPDATE_FORM_OPTIONS.find((candidate) => candidate.option === toggle.option);
      if (option !== undefined) expect(option.label).toBe(toggle.label);
    }
  });

  it('never offers a CLI-only option', () => {
    const offered = new Set(UPDATE_FORM_OPTIONS.map((option) => option.option));
    for (const only of UPDATE_CLI_ONLY_OPTIONS) expect(offered.has(only)).toBe(false);
  });
});
