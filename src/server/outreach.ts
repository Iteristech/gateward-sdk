import {
  deleteForm,
  deleteSubmission,
  getFormDefinition,
  getSubmission,
  listForms,
  listSubmissions,
  putForm,
  updateSubmission,
  type PutFormInput,
  type SubmissionStatus,
} from "../core/forms.js";
import {
  addSuppression,
  broadcast,
  broadcastSlice,
  checkSuppression,
  createMailingList,
  deleteMailingList,
  deleteSubscriber,
  deleteTemplate,
  getNotification,
  listMailingLists,
  listNotifications,
  listSubscribers,
  listTemplates,
  putTemplate,
  removeSuppression,
  sendNotification,
  updateMailingList,
  type BroadcastInput,
  type BroadcastSlice,
  type BroadcastSliceInput,
  type CreateMailingListInput,
  type SendNotificationInput,
} from "../core/messaging.js";
import type {
  FormDefinition,
  FormSubmission,
  MailingList,
  NotificationRecord,
  NotificationTemplate,
  QueuedNotification,
  Subscriber,
  SuppressionStatus,
} from "../core/types.js";
import { ServerClient } from "./client.js";

/** Messages, templates, mailing lists and forms of an app. */
export abstract class OutreachClient extends ServerClient {
  // ---- Notifications and templates (`notifications:send`) --------------

  /** Queue a message. The Core's worker delivers it through the app's
   *  providers, retrying; read the outcome with {@link getNotification}. */
  sendNotification(appId: string, input: SendNotificationInput): Promise<QueuedNotification> {
    return sendNotification(this.http, this.auth, appId, input);
  }

  listNotifications(
    appId: string,
    query?: { status?: "pending" | "sending" | "sent" | "failed" | "skipped" },
  ): Promise<NotificationRecord[]> {
    return listNotifications(this.http, this.auth, appId, query);
  }

  getNotification(appId: string, id: string): Promise<NotificationRecord> {
    return getNotification(this.http, this.auth, appId, id);
  }

  listTemplates(appId: string): Promise<NotificationTemplate[]> {
    return listTemplates(this.http, this.auth, appId);
  }

  /** Store a template. One named after an authentication kind replaces that
   *  email's wording (and must contain `{{token}}`); any other name is one you
   *  send by name. */
  putTemplate(
    appId: string,
    kind: string,
    locale: string,
    template: { subject: string; bodyText: string },
  ): Promise<NotificationTemplate> {
    return putTemplate(this.http, this.auth, appId, kind, locale, template);
  }

  deleteTemplate(appId: string, kind: string, locale: string): Promise<void> {
    return deleteTemplate(this.http, this.auth, appId, kind, locale);
  }

  // ---- Mailing lists (`lists:manage`; broadcasting needs `notifications:send`)

  listMailingLists(appId: string): Promise<MailingList[]> {
    return listMailingLists(this.http, this.auth, appId);
  }

  createMailingList(appId: string, input: CreateMailingListInput): Promise<MailingList> {
    return createMailingList(this.http, this.auth, appId, input);
  }

  updateMailingList(
    appId: string,
    slug: string,
    patch: Parameters<typeof updateMailingList>[4],
  ): Promise<MailingList> {
    return updateMailingList(this.http, this.auth, appId, slug, patch);
  }

  /** Erases the list and all its subscribers. */
  deleteMailingList(appId: string, slug: string): Promise<void> {
    return deleteMailingList(this.http, this.auth, appId, slug);
  }

  listSubscribers(
    appId: string,
    slug: string,
    query?: Parameters<typeof listSubscribers>[4],
  ): Promise<Subscriber[]> {
    return listSubscribers(this.http, this.auth, appId, slug, query);
  }

  deleteSubscriber(appId: string, slug: string, id: string): Promise<void> {
    return deleteSubscriber(this.http, this.auth, appId, slug, id);
  }

  /** One message per active, unsuppressed subscriber, each with their own
   *  unsubscribe link. Returns how many were queued. A list with more than 5000
   *  people is refused: use `broadcastSlice`. */
  broadcast(appId: string, slug: string, input: BroadcastInput): Promise<number> {
    return broadcast(this.http, this.auth, appId, slug, input);
  }

  /** Writes to part of a long list and says where to go on. Keep `next`: starting
   *  over writes twice to those who already have it. Needs Core 0.13.0. */
  broadcastSlice(
    appId: string,
    slug: string,
    input: BroadcastSliceInput,
  ): Promise<BroadcastSlice> {
    return broadcastSlice(this.http, this.auth, appId, slug, input);
  }

  checkSuppression(appId: string, email: string): Promise<SuppressionStatus> {
    return checkSuppression(this.http, this.auth, appId, email);
  }

  /** Block broadcasts to an address, whatever list it is on. */
  addSuppression(
    appId: string,
    email: string,
    reason?: "manual" | "bounce" | "complaint",
  ): Promise<void> {
    return addSuppression(this.http, this.auth, appId, email, reason);
  }

  removeSuppression(appId: string, email: string): Promise<void> {
    return removeSuppression(this.http, this.auth, appId, email);
  }

  // ---- Contact forms (`forms:manage`) -----------------------------------

  listForms(appId: string): Promise<FormDefinition[]> {
    return listForms(this.http, this.auth, appId);
  }

  getFormDefinition(appId: string, slug: string): Promise<FormDefinition> {
    return getFormDefinition(this.http, this.auth, appId, slug);
  }

  /** Create or replace a form's whole definition. */
  putForm(appId: string, slug: string, input: PutFormInput): Promise<FormDefinition> {
    return putForm(this.http, this.auth, appId, slug, input);
  }

  /** Erases the form and all its submissions. */
  deleteForm(appId: string, slug: string): Promise<void> {
    return deleteForm(this.http, this.auth, appId, slug);
  }

  listSubmissions(
    appId: string,
    slug: string,
    query?: { status?: SubmissionStatus; limit?: number; offset?: number },
  ): Promise<FormSubmission[]> {
    return listSubmissions(this.http, this.auth, appId, slug, query);
  }

  getSubmission(appId: string, slug: string, id: string): Promise<FormSubmission> {
    return getSubmission(this.http, this.auth, appId, slug, id);
  }

  updateSubmission(
    appId: string,
    slug: string,
    id: string,
    status: SubmissionStatus,
  ): Promise<FormSubmission> {
    return updateSubmission(this.http, this.auth, appId, slug, id, status);
  }

  deleteSubmission(appId: string, slug: string, id: string): Promise<void> {
    return deleteSubmission(this.http, this.auth, appId, slug, id);
  }
}
