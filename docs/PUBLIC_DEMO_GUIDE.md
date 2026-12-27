# Public demo guide

Use the built-in biology sample or your own synthetic worksheet. The demonstration supports selectable-text short-answer PDFs up to 10 MiB, eight pages, and forty questions with readable source context. You can inspect and correct question selections before answering. You can type throughout the workflow and deny microphone permission. Preview and approve the exact wording before adding an answer. Export creates a separate PDF.

The public demo shares three ten-minute processing windows per day. Daily limits reset at midnight UTC. The home page may still be available after the worksheet service reaches its limit. Save approved answers while the session is available.

Claros stores a worksheet, its derived working data, and any exported PDF for the session. Session links require the original browser session and have a limited access window of up to 24 hours. The private R2 bucket has a two-day expiration rule. Cleanup runs asynchronously, so copies can remain after the access window closes. Avoid uploading student records, personal identifiers, or sensitive documents.

When provider processing is enabled, extracted worksheet text and draft wording may be sent to OpenAI to find relevant text or suggest wording. Tutoring checks can also send recent conversation text and previously released guidance. Claros keeps the released guidance with the worksheet for the same access and retention window so earlier hints still count when you reopen a question. Student conversation stays in browser memory. If you start voice, audio goes to OpenAI Realtime. Claros does not store raw audio. The service is an early demonstration. Accessibility, privacy and security evaluation are scoped to the checks described in the project documentation.
