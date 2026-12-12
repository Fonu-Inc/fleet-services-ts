# KYC context

Verifies an onboarding application (and later an installer or partner) against
the registry providers and the documents the applicant uploaded, and hands the
verdict to whoever owns the subject.

## Shape

```
POST /auth/internal/kyc/verifications   open a verification (service callers only)
GET  /auth/internal/kyc/verifications/:id  state, results, masked identifiers
```

Opening is idempotent per `(subjectType, subjectId, idempotencyKey)`, so a
retried submit returns the row already there instead of a second one, and a
subject has one live verification at a time (a database index, not a read).

## Lifecycle

`queued → reading_documents → checking → (waiting_to_retry) → passed | failed | needs_review`

- Final states are terminal; nothing reopens one.
- A retry only re-buys the checks that went unanswered. An answer that came
  back is stored and never asked again.
- Five retries, at 1, 2, 4, 8 and 15 minutes after the first attempt. The sixth
  attempt is the last: after the fifth failed try the verification finishes
  `needs_review` rather than retrying forever.

## Safety rules

- **Never rejects on an outage.** `unavailable` is retried; only a spent budget
  sends the case to a person.
- **Form beats OCR.** A number the applicant typed outranks one read off a
  photo, in the check and in the contradiction it raises.
- **A contradiction blocks approval, never causes a refusal.** OCR on Nigerian
  paperwork is good enough to be worth a look, not good enough to end a case.
- **A low-confidence read is no read.** Under 0.6 the field is ignored.
- **Missing input is a review, not a failure.** No `identificationType`, no
  document worth reading: `needs_review`.

## Restart and multi-pod safety

Nothing is held in memory between steps; every step is a repository write, so a
crash mid-verification leaves a row the sweep picks up again.

The sweep is a timer, not a queue: each tick claims one row at a time, leases
it when it starts and uses `for update skip locked`, and every pod runs it. The
lease is what keeps two pods off the same row, so there is no leader election
to add; every write of an attempt is conditional on still holding it. A final
state is delivered under the same lease, which is how a result survives a
restart between saving the verdict and handing it over.

## Listening

A subject owner registers a `KycResultListener` for its `subjectType` in its
constructor; `KycResultListeners` is exported by `KycModule` for that. With no
listener the result is left undelivered and the sweep keeps trying, so a module
deployed before its listener is not silently skipped. A listener that throws
releases the lease, and the delivery is retried.

## Configuration

`KYC_ALLOWED_CALLERS` (empty means nobody), `KYC_SWEEP_INTERVAL_MS`,
`KYC_SWEEP_BATCH_SIZE`, `KYC_LEASE_MS`; provider keys and the OCR URL are in
`.env.example`. All are bounded in `AppConfigService`: an out-of-range number
falls back with one warning instead of breaking `setTimeout` or a SQL limit.
