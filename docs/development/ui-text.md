# Writing UI text

These rules apply to every text in the panel, the dashboard card, setup, options, repairs,
actions and triggers. They keep the screens short. Details and background belong in `docs/`.

## Rules

1. Add a help text only when the field would be filled in wrong without it.
2. Say what the user can do, not what the system doesn't do or guarantees.
3. No reasons ("…, because", "…, so that") and no time limits or numbers that only the docs
   need.
4. One sentence, two at most. No semicolons, no dash chains, no "Note:".
5. Title, subtitle and help text don't repeat each other. What the title says, the subtitle
   leaves out.
6. Errors say what happened and what to do now. Two short sentences at most, no list of causes.
7. Limits (characters, counts, value ranges) go into the error message, not into the label.
8. No developer terms: registry, native, draft, request, metadata, payload, MiB, role.
9. Name the app "Smart Plants" in its own panel only when it's otherwise unclear who is meant.
10. Use the glossary below.
11. English uses sentence case and contractions, as Home Assistant does ("can't", "isn't").
    German uses "du", no "Bitte" and no exclamation marks.
12. Special cases and background go into `docs/`. The UI links there at most, with a short
    "Learn more".

## Glossary

| English | German |
| --- | --- |
| log care | Pflege eintragen |
| entry (care entry) | Pflegeeintrag |
| watering | Gießen |
| alert | Hinweis |
| sensor | Sensor |
| target | Zielwert |
| retire | Archivieren |
| snooze | Stummschalten |

## Checklist for a new text

- Put it into `frontend/src/translations/en.ts` (panel and card) or `strings.json` (backend),
  and translate it as described in [Translations](translations.md).
- Read it in the place where it shows up. If the title or the field next to it already says
  it, drop it.
- When a text moves into `docs/`, check that the docs page describes what the code does.
