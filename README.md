# patient-risk-scoring

Reads a paginated patient API that sometimes fails, scores each patient's risk from blood
pressure, temperature and age, and lists who is high risk, who has a fever and whose data is
bad. All of the data is simulated.

One rule shapes the design: **the lists are right, or there are none.** A wrong list looks
just like a right one, so when the program can't be sure, it stops and says why.

## Use it

Needs Node 22.18 or newer, which runs TypeScript directly. There are no runtime dependencies.

```sh
npm install
npm run check                                 # formatting, types and tests

npm run cli -- mock runs/a                    # our own unreliable API, on this machine
npm run cli -- replay runs/a                  # the same report, from the saved replies
npm run --silent cli -- scores runs/a         # the lists and every score, as JSON
```

For the real API, copy `.env.example` to `.env` and fill in the address and the key.

```sh
npm run cli -- collect runs/live --live
npm run cli -- submit runs/live --confirm <digest> --live   # uses one of the attempts
```

Each run needs a new folder. `.env` and `runs/` are git-ignored.

## How it works

```text
reading -> record -> answer -> retry + collect -> score -> report -> ticket
                       ^
      port: http (the real API), folder (saved replies), mock (our own API)
```

The top row decides everything and does no I/O. `collect` is a state machine: it takes a
reply and the time so far, and gives the next request or the end. The ports below only carry
that out, so the same code runs against the real API, a saved run or a fake one.

What always holds, and what holds it:

- **Bad data is never confused with a bad reply.** A reading is valid, missing or malformed.
  A renamed or nested field is none of those: it means we don't know the format, so the page
  is asked for again, and never scored as if the reading were missing.
- **Pages must add up.** A read counts only when it holds as many different patients as the
  API said, on the pages it said.
- **One read isn't trusted.** The list is read four times. A value is used only if at least
  two reads gave it and none gave another. It counts as missing only if every read lacks it.
- **Every way of failing has a decision.** Replies are one closed union, and the compiler
  rejects a `switch` that forgets a case. Waits double up to a minute, a wait the API asks for
  is obeyed, and tries, waits and the whole run have limits.
- **Stages can't be skipped.** Only a complete dataset makes a report, only a report makes a
  ticket, and only a ticket confirmed by its digest is submitted. `tests/types.test.ts` holds
  the shortcuts that must not compile.
- **Every reply is saved before it is read,** so any run can be told again without the API.
- **A submission is sent once.** A timeout or a 500 is called unknown, since it may have
  counted, and the same folder can't be sent again.
- **The key goes only to the https address you set.** Redirects aren't followed, and the key
  is held in a private field that doesn't print.

[GAPS.md](GAPS.md) lists what the brief leaves open and what the program does about it.

## How I verified this

**By hand: nothing.** No person checked a score, a list or a line of this code. The repository's
owner made decisions and never read the code. The aim was to find out whether AI, guided only by
talking, could get this right within the three attempts allowed. Claude and the programs it
wrote did all the checking below, so judge it as that.

**The result**

- One submission, the first of three: 100 out of 100. Just before sending, Claude expected 100
  and a pass with all three lists right, and was about 90% sure. It told the owner only
  afterwards, so nothing outside Claude's own working shows that prediction came first.
- What that doesn't show: the real data had none of the hard cases in [GAPS.md](GAPS.md), so
  those rules were never marked. A 28-line script, run on the same saved replies, gives the
  same three lists. The rest of this program is for the days the API is worse than it was.

**Against the real API**

- The program read the list four times in one run, the Rust version below did the same, and
  one more read used the API's smaller default page. All nine reads gave the same records and the same three lists.
- The API sent 429, 502, 503, a reply in a second format and, once, a web page asking if this
  was a browser. The program asked again after each of the first four, and stopped at the last
  without giving lists. Soon after, the same request was answered as usual.

**Edge cases tried on purpose**

- Every boundary of every band, blood pressures whose halves fall in different stages, and
  each invalid value the brief names, sent through the whole program rather than straight to
  the scoring functions.
- 1,000 simulated APIs, each with about 50 patients and its own mix of failures, odd shapes,
  shuffled pages and dropped readings. The patients are built from the scores they should get,
  so the right answer doesn't come from the code being tested. About 800 finish, all with the
  right lists, and the rest stop and give none.
- Timeouts, dropped connections, half a body, a body that is too large and redirects,
  over real sockets.

**Two implementations** (the other two programs and the real replies aren't in this repository)

- Claude built this in Rust first and then ported it. On the saved real replies the two give the
  same scores byte for byte. On 3,000 simulated APIs they finish or stop on the same ones,
  with the same reports.
- A third scorer, also by Claude, in Python and written separately, gives the same three lists
  from the real replies.

**Do the tests notice?**

- Claude broke the code on purpose in 14 ways, such as `> 65` made `>= 65`, reading the list
  once instead of four times, or following redirects. Each one failed at least one test.
- Then a second Claude, given only the brief and the repository, tried its own breaks. The tests
  missed several: a renamed key header, a wrong path, and a command that sent twice. The code
  was right, but nothing would have noticed if it weren't. Tests now cover all of those.

**With more time**

- Agree with whoever owns the API on impossible values. A temperature of 38.6 is probably
  Celsius, and today it scores as normal and is shown for a person to look at.
- Read the API's second format instead of asking again. It doesn't say if there is a next
  page, so its documentation comes first.
- Run it on a schedule against the real API, to learn how often readings change between reads.

## AI usage

Almost all of this is AI's work, and Claude drove it. The owner worked only at the decision
level, by talking, and didn't read a line of the code.

| Who                      | What                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ChatGPT**              | A first version in Rust                                                                                                                                   |
| **Claude** (Claude Code) | Reviewed that version and rebuilt it; the design, all the code and tests here, the checks, the calls to the real API, the submission, and these documents |
| **The owner**            | Supplied the brief and the API key, made this repository, and gave the guidance below                                                                     |

**The owner's guidance**

- Build it in Rust first, then port it to TypeScript one to one once it holds up. Submit the
  TypeScript, and keep the Rust as a check.
- Look for the ways it can fail that the brief doesn't name, and list them. The question that
  began it: "What other non-happy outcomes are we not accounting for?"
- Leave the real API alone until told. Later: read it, and later still, submit once.
- Yes to three rules that Claude proposed: score impossible values and show them, count numbers
  sent as text, and give no lists when a reading keeps changing.
- One correction. After the first real read, Claude said those three rules had turned out not to
  matter. The owner: they may well matter, they just didn't come up in that sample.
- Predict the score before submitting, and say here exactly who did what.

**What the AI got wrong**

- **Claude looked for the wait in the wrong place.** The program obeyed the standard `Retry-After` header,
  and its tests passed. The first real read showed the API puts the wait in the reply's body
  instead, so the program had been ignoring it and guessing. The saved replies made that
  visible: five 429s in a row, each saying how long to wait. It now reads both.
- **ChatGPT's version scored a renamed field as a missing one.** A page with
  `vitals: { temperature }` gave those patients 0 for temperature, listed them as bad data and
  reported success. Claude found it by feeding odd shapes to a fake API. A field we don't know now stops
  the run.
- **Claude didn't show its prediction before sending.** The owner had asked for one, to check
  the result against. Claude kept it to itself, sent, and then showed it beside the result
  with more detail than it had predicted.
- **Claude gave the owner too much credit.** The first draft of this page said "I" for work Claude
  had done, and listed the three rules as the owner's own. The owner had it corrected.
