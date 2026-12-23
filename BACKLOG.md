# Backlog

Bugs and improvements found by reading and reproducing against the code. An item is listed only once it was
reproduced (B, a bug) or has a clear use (I, an improvement). Highest impact first within each part.
Gaps that are known and accepted are in CLAUDE.md, not here.

## Done

- **B1 Restoring the wrong JSON file wiped everything.** Settings → Import JSON took any JSON object, including the
  Mortgage page's own export, and replaced all data with empty defaults. It now needs a transactions list.
- **B2 A save whose answer was lost dropped later changes.** The retry got a conflict with the window's own save.
  The server now recognizes a window's own versions.
- **B3 Overlapping files imported together were counted twice.** Duplicates were checked only against stored
  transactions, not between the files of one import.
- **B4 A same-day refund was marked as a duplicate of its purchase.** The direction is now part of the match.
- **B5 CSV amounts like `(25.00)`, `25.00-` or a negative in a debit column** were unreadable or got the wrong direction.
- **B6 Impossible CSV dates were accepted** (month 13), and DD/MM was detected from only the first 20 rows.
- **B7 A transaction could be saved without a date,** after which no page listed it. Transactions and subscriptions now
  need a name, a positive amount and (transactions) a date.
- **B8 Keywords under a misspelled category were dropped silently** in Settings.
- **B9 The Mortgage page's summary mixed loans and homes.** With several active loans it now adds them all up against all
  properties. Loan and payment forms check what's typed, escrow can be entered, and an unreadable JSON file is refused.
- **B10 Interest saved was wrong with part of the payment history,** and paid-off loans were compared past their payoff.
- **B11 Statement PDFs:** Lakeview's escrow was stored as 0, a missing balance or due date was imported anyway, and a
  savings statement could go into checking.
- **B12 Net worth:** a paid-off loan without a payoff date was owed forever; projection changes that had already begun
  were counted twice; Reset left some assumptions.
- **B13 Disconnecting and reconnecting a bank duplicated its history.** Its accounts are continued and rows matched.
- **B14 Some ID and account numbers weren't removed** from vault text: before a comma, spaced, or in other groupings.
- **B15 The vault could crash** when an answer named a deleted document, and kept the last answer after locking.
- **B16 Property tax:** a letter could ask for the notice's value or more; a rewritten letter didn't show; the CSV import
  took a lot's size or a price per square foot, and skipped rows over their date format or a space in a header.
- **B17 Files uploaded but never saved stayed on the server** (receipts, policies, tax forms).
- **B18 Paychecks on the 1st and 15th were misread,** and one moved over a month end showed in the wrong month.
- **B19 A refinanced loan's old payments came back as a guessed bill.**
- **B20 Editing a calendar bill without a start gave it one.**
- **B21 Taxes:** the W-4 change was spread over paychecks already gone; interest was overestimated and mortgage interest
  missed early in the year; changing a form's type kept its old amounts; one bank's form could count as another's;
  2026's charity rules and the separate filers' dependent care limit were missing.
- **I1 Two-digit years and dates with a time** in CSV files.
- **I2 A warning when a bank profile's columns aren't in the file,** instead of a preview of unexplained parse errors.
- **I3 Trends shows months without transactions** as zero instead of leaving them out of the axis.
- **I4 Dependency security updates** that need no major version.
- **I6 Clearer messages** when Claude's answer is cut off, and on Market Pay when a level has no range to place pay in.
- **I7 Manual subscriptions match detected bills by whole words,** not letters inside another word.
- **B22 The combined mortgage view kept only one loan's balance** in a month when several were owed. It now adds them up,
  orders its table by month, and has a calculator for each active loan.
- **B23 Projection changes that can't take effect** now say why, and a property can't be picked for deposits or payoffs.
- **B24 A change made while newer data was loading could overwrite it.** If that save had to be retried, it went out on
  top of the other window's version without a conflict.
- **I5 React Router 7 and Vitest 5,** which clear the last `npm audit` findings.
- **I8 A price rise is the new fixed price from its first month** in the Bills Calendar and Bills & Policies. The month
  after it, the calendar used to show an average with the old price.

## To do

Nothing open. The known gaps are in CLAUDE.md.
