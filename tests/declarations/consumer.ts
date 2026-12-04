import { MailMessage, type MailEvents, type Mailer, type MailModuleRootOptions, type MailModuleStructure, type SmtpAuth } from '@nestjs/mail';

// Compile-time checks against the built declarations in `dist`, as a consumer
// sees them. Verified by `tsc -p tests/declarations` after `npm run build`.

// What public signatures name can be named by an app.
export type Named = [MailModuleRootOptions, MailModuleStructure, SmtpAuth];

// What the package marks as internal is not in its declarations.
export function internals(mailer: Mailer, events: MailEvents) {
  // @ts-expect-error internal: the module drains the mailer on shutdown
  mailer.drain;
  // @ts-expect-error internal: only the package publishes events
  events.emit;
  // @ts-expect-error internal
  events.complete;
  // @ts-expect-error a message is built by the mailer, never by hand
  new MailMessage();
  mailer.send;
  events.events$.subscribe();
}
