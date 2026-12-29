# ui-tells

A design skill for coding assistants. It covers critique, visual direction, interactive prototypes, implementation and focused repairs. The instructions and diagnostic messages are in Korean. The skill description includes English and Korean prompts.

Start with the audience, the decision they face, what already works and an observation that would rule out a proposed direction. A gallery and a store can show the same ceramic works. The gallery may preserve each composition while the store needs comparable sizes, prices and stock states. Each choice has a different test.

## Reference research is part of making a design

For a new design or substantial redesign, a short product request is enough. The assistant running this skill uses its own search and browser tools to [find comparable experiences](skills/ui-tells/benchmark.md) before drafting. It compares the same decision across services, picks techniques that fit, combines them into one coherent flow and checks the result against the originals. No shortlist from the user is needed. A source restriction, a prescribed design or a narrow repair changes that scope.

The host provides search, browsing and visual judgment. The bundled browser checker can collect comparable screenshots of pages the assistant has found. If access is limited, the assistant identifies the gap and uses the available evidence.

## Choosing a composition

For open-ended work, the assistant draws a small baseline and two alternatives with the same content before commissioning final artwork or building the product. It inspects the actual sketches, chooses a direction and checks what survived in the finished work. The comparison considers the first impression and the decision users make, even when those happen on different screens. Existing design constraints, targeted fixes and review-only requests keep their original scope.

Use the [comparison guide](skills/ui-tells/verification.md) to place two to four local captures at the same scale. The command creates a standalone HTML viewer and two overview images in a new folder. Open both images. Inspect the work at its native size as well. Files contain the original captures and should stay private. Add `--html-only` if Chromium is unavailable. This skips rendering and dimension checks.

```sh
node "$SKILL_DIR/compare.mjs" first.png second.jpg third.png --out "$OUT"
```

Exit 1 flags byte-identical inputs, 2 indicates bad input, 3 a runtime failure and 4 a dimension mismatch. A successful export does not evaluate originality, usability or preference.

## Use it

Copy the files at the top level of `skills/ui-tells/` together into the skill directory your host recognizes. Keep the Markdown references, shell script and all JavaScript modules together. Local captures under `.design/` are excluded. The working copy can differ from a published version. Automatic selection depends on the host.

For a fresh project-local copy, use a **new** destination. Use `.agents/skills/ui-tells` for Codex or `.claude/skills/ui-tells` for Claude Code. Run from the repository root.

```sh
dest=/path/to/project/.claude/skills/ui-tells
mkdir -p "$(dirname "$dest")" &&
  mkdir "$dest" &&
  cp skills/ui-tells/*.md skills/ui-tells/*.mjs skills/ui-tells/audit.sh "$dest/"
```

Try a request that makes the scope clear.

- “Use ui-tells to review the checkout. Trace where I can cancel or resume. Leave the files untouched.”
- “Use ui-tells to prototype the first screen of an artist's archive with these images. Show the smallest crop.”
- “Use ui-tells to fix the off-screen menu. Keep the current type, color and actions.”

[SKILL.md](skills/ui-tells/SKILL.md) routes the work. [Craft](skills/ui-tells/craft.md) covers content, art direction, references and counterexamples. [New work](skills/ui-tells/greenfield.md) covers starting without an existing surface. The [visual review](skills/ui-tells/ai-tells.md), [typography](skills/ui-tells/typography.md) and [case history](skills/ui-tells/lessons.md) describe failure modes. Use the [verification guide](skills/ui-tells/verification.md) for interactions, screen states, media and evidence. [Optional integrations](skills/ui-tells/handoff.md) are independent of the main workflow.

## Source and browser checks

Set `SKILL_DIR` to the installed folder and point `URL` at a safe local example. Bash and standard Unix tools run the static checks. Node 22+ and an installed Chrome or Chromium run the browser checks. Set `CHROME_PATH` if discovery fails. The checker starts a temporary profile. Use non-sensitive data and inspect the actual page and theme.

```sh
SKILL_DIR="$PWD/skills/ui-tells"
URL=http://localhost:3000/
bash "$SKILL_DIR/audit.sh" ./src
node "$SKILL_DIR/measure.mjs" shot "$URL" --viewport 390x844,844x390,1440x900 --theme light,dark --full
node "$SKILL_DIR/measure.mjs" contrast "$URL" --expect 'main h1' --w 390 --json
node "$SKILL_DIR/measure.mjs" overflow "$URL" --viewport 390x844
```

- `audit.sh` detects CSS declarations, Tailwind utilities, JSX and Korean typography. It includes inline styles in supported markup. A palette or typeface triggers a review prompt. Check the intention and the rendered result before changing it.
- `measure.mjs` also supports `recon`, `census`, `fonts`, `motion`, `tokens`, `chart` and `icon`. Color counts describe occurrences in styles. Equal computed colors can come from different declarations. SVG geometry can suggest a chart axis worth checking. Review the underlying values, zero baseline and local conventions for gains and losses. Inspect small marks and complex backgrounds at their final size.
- `--w 390` now requests 390×844. Use `--viewport` for exact pairs. Check actual dimensions in the result. Browser emulation leaves real-device behavior untested. `--json` returns an array with the same decisions as the text output. Consumers of previous output should check field names, capture paths and exit handling.

| Exit | Source scan | Browser run |
|---|---|---|
| 0 | No HIT in applicable checks. Review prompts and N/A can remain | Observation completed |
| 1 | HIT found | Failure or review signal |
| 2 | Invalid arguments or configuration | Invalid arguments |
| 3 | Cannot scan | Browser or page error |
| 4 | Incomplete, includes SKIP | Missing coverage, samples or expected state |

Retain findings on incomplete runs. A clean automated check leaves visual judgment, assistive technology, task completion and recovery for direct evaluation.

## Optional source configuration

The scanner looks for `.design/audit.conf` starting from the first target, or accepts `--config <file>`. The file is parsed as data. Use the supported assignments below. Omit `DIALECTS` for detection. Shell commands, substitutions and extra keys are unsupported. Hex exceptions take an extended regular expression and require a reason.

```ini
DIALECTS="css tailwind jsx locale.ko"
TOKEN_BRAND="--accent"
TOKEN_STATUS="status-"
THEME_STRATEGY="class"
MIN_CORPUS=8
IGNORE_HEX="FEE500|03C75A|4285F4"
IGNORE_HEX_REASON="Identity provider colors fixed by the provider"
```

## Evaluate changes to the skill

```sh
bash tests/run-fixtures.sh
node tests/package.test.mjs
node tests/runtime.test.mjs
```

The commands exercise scanner behavior, package links and one isolated Chromium tab with local fixtures. Assess design and host routing separately using the [selection matrix](tests/triggers.md), [briefs](tests/briefs.md) and [blinded evaluation protocol](tests/evaluation.md). Record the first attempt and the revision independently.

## License

MIT
