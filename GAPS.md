# Gaps

What the brief doesn't settle, what the program does, and why it matters. Claude found these and
proposed the rules. The owner approved the ones for impossible values, numbers sent as text and
readings that keep changing. Most tests for the rules
have names that begin with `gap:`.

## Rules the brief leaves open

"Shown" means the report lists it under "Look at these before submitting".

| Gap                                                               | Why it matters to the lists                           | What the program does                                                                       |
| ----------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Impossible values (age 700, temperature 38.6)                     | Scored, or a data quality issue?                      | Scored by the rules, and shown. The brief calls only missing or non-numeric values invalid. |
| A number sent as text (`"98.6"`, `"45"`)                          | If invalid, it adds an issue and loses points of risk | Valid, and shown                                                                            |
| Temperature between 99.5 and 99.6, or 100.9 and 101.0             | 99.55 rounded up would add a fever patient            | The lower band, and shown                                                                   |
| Text with a unit or another form (`"99.6F"`, `"1e2"`, `"120-80"`) | May be a real reading, or an issue                    | Invalid; what was sent is shown                                                             |
| Decimals in blood pressure or age                                 | 129.9 is elevated or stage 1; 65.5 is over 65 or not  | Compared as it is, so elevated and over 65; shown                                           |
| Blood pressure the wrong way round (`92/145`)                     | Swapped back, the score can change                    | Not swapped; shown                                                                          |
| IDs that differ only by case or spaces                            | One person could be listed twice                      | Both kept as sent; shown                                                                    |
| The same ID twice in one read                                     | Which record counts?                                  | The read starts again; if it stays, no lists                                                |
| Risk of a patient with an invalid reading                         | The other readings may still reach 4                  | Can be on both lists                                                                        |
| "About 50" patients                                               | The only outside check on the number                  | Under 40 or over 60 is shown                                                                |
| Whether a submission that fails uses an attempt                   | There are three                                       | Never sent again by itself                                                                  |

## Ways the API can fail

"Seen" means the real API did it. The rest are guesses, tried on a simulated API.

| Failure                                                      | From  | What the program does                                                                 |
| ------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------- |
| 429 with the wait in the body, and no `Retry-After` header   | Seen  | Waits as long as it says                                                              |
| 502, which the brief doesn't name, and 503                   | Seen  | Asked again                                                                           |
| A second format: `patients`, `total_records`, `current_page` | Seen  | Asked again. It has no sign of a next page, so it can't be checked like the usual one |
| 403 with a web page that checks for browsers, once           | Seen  | Stops, as at any plain no; run it again later                                         |
| Invalid and missing readings, the same in every read         | Seen  | Score 0, and a data quality issue                                                     |
| 200 with an error, HTML or half a body; 408, 504; a timeout  | Guess | Asked again                                                                           |
| A renamed or nested field                                    | Guess | Asked again; if it stays, no lists                                                    |
| Patients moving between pages; a wrong total                 | Guess | The read starts again; after four restarts, no lists                                  |
| A reading that is there in some reads and not others         | Guess | Used if two reads gave it; shown                                                      |
| A reading that differs between reads                         | Guess | No lists. It reads eight times first, to tell how often each value came               |
| `Retry-After` as a date, or very long                        | Guess | Obeyed up to three minutes, then the run stops                                        |

A few reads on one evening don't settle the guesses, so their rules and tests stay.

## What it can't catch

- **An API that is wrong the same way every time:** patients left out with a total to match, or
  a wrong value in every read. Only the count, and values that are hard to believe, are shown.
- **Data that changes** between the read and the submission.
- **A reading that all four reads happen to drop.** If one in a hundred were dropped at random,
  that would be one in a hundred million for each reading.
