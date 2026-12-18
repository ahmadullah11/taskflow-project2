import { ObjectId } from "mongodb";
import { getNotificationsCollection, getUsersCollection } from "./mongodb";
import { sendTaskAssignmentEmail } from "./mailer";
import { AuthUser, NotificationDoc } from "./types";

interface TaskAssignmentNotificationInput {
  recipientId: string;
  recipientEmail?: string;
  recipientName?: string;
  actor: AuthUser;
  taskId: string;
  taskCode: string;
  taskTitle: string;
  taskDescription?: string;
  taskCategory?: string;
  taskPriority?: string;
  message: string;
}

/**
 * Creates an in-app notification and sends an email telling a user they were
 * assigned a task.
 *
 * Notifications are best-effort: a failure here is logged but never blocks the
 * task create/update request that triggered it.
 */
export async function createTaskAssignmentNotification({
  recipientId,
  recipientEmail,
  recipientName,
  actor,
  taskId,
  taskCode,
  taskTitle,
  taskDescription,
  taskCategory,
  taskPriority,
  message,
}: TaskAssignmentNotificationInput): Promise<void> {
  // Assigning a task to yourself should not notify you about your own action.
  if (!recipientId || recipientId === actor.id) return;

  try {
    const notificationsCol = await getNotificationsCollection();
    const notification: NotificationDoc = {
      userId: recipientId,
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      taskId,
      taskCode,
      taskTitle,
      type: "assignment",
      message,
      isRead: false,
      createdAt: new Date(),
    };

    await notificationsCol.insertOne(notification);
  } catch (err) {
    console.error("Create task assignment notification error:", err);
  }

  // Always prefer the recipient's current email from the users collection so
  // stale denormalized assignee data can never prevent delivery.
  let email = recipientEmail;
  let name = recipientName;
  try {
    const usersCol = await getUsersCollection();
    const recipient = ObjectId.isValid(recipientId)
      ? await usersCol.findOne({ _id: new ObjectId(recipientId) })
      : await usersCol.findOne({ _id: recipientId as unknown as ObjectId });
    if (recipient?.email) {
      email = recipient.email;
      name = recipient.name || name;
    }
  } catch (err) {
    console.error("Lookup task assignment email recipient error:", err);
  }

  if (email) {
    await sendTaskAssignmentEmail({
      to: email,
      toName: name,
      actorName: actor.name,
      actorEmail: actor.email,
      taskId,
      taskCode,
      taskTitle,
      taskDescription,
      taskCategory,
      taskPriority,
    });
  }
}
