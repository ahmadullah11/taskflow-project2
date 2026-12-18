import { NextRequest, NextResponse } from "next/server";
import {
  getNotificationsCollection,
  getTasksCollection,
  getUsersCollection,
  getTaskCommentsCollection,
} from "@/lib/mongodb";
import { getCurrentUser } from "@/lib/auth";
import { ObjectId, Filter } from "mongodb";
import { TaskDoc, TaskPriority, TaskStatus } from "@/lib/types";
import { normalizeTaskImage } from "@/lib/image-utils";
import { createTaskAssignmentNotification } from "@/lib/notifications";
import { canEditTask } from "@/lib/permissions";

const VALID_STATUSES: TaskStatus[] = ["Todo", "In Progress", "Completed"];
const VALID_PRIORITIES: TaskPriority[] = ["low", "medium", "high", "urgent"];

function buildTaskQuery(id: string): Filter<TaskDoc> {
  // A 24-char hex string is an ObjectId; anything else is treated as a task code.
  if (id.length === 24 && ObjectId.isValid(id)) {
    return { $or: [{ _id: new ObjectId(id) }, { taskCode: id }] };
  }
  return { taskCode: id };
}

export async function GET(
  req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await props.params;
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json(
        { error: "Authentication required to view tasks." },
        { status: 401 }
      );
    }

    const tasksCol = await getTasksCollection();

    const query = buildTaskQuery(id);

    const task = await tasksCol.findOne(query);

    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    // Non-admin users can only view tasks strictly assigned to them.
    if (user.role !== "admin") {
      const isAssigned =
        task.assigneeId === user.id || task.assignee?._id === user.id;
      if (!isAssigned) {
        return NextResponse.json(
          { error: "Access denied: You can only view tasks assigned to you." },
          { status: 403 }
        );
      }
    }

    return NextResponse.json({
      task: {
        ...task,
        _id: task._id!.toString(),
      },
    });
  } catch (err) {
    console.error("Get task error:", err);
    return NextResponse.json(
      { error: "Failed to fetch task" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const isAdmin = user.role === "admin";

    const { id } = await props.params;
    const body = await req.json();
    const { title, description, category, priority, status, assigneeId, image, imageUrl } =
      body;

    const tasksCol = await getTasksCollection();
    const usersCol = await getUsersCollection();

    const query = buildTaskQuery(id);

    const task = await tasksCol.findOne(query);
    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    const previousAssigneeId = task.assigneeId || task.assignee?._id || null;
    let nextAssigneeId = previousAssigneeId;

    const userCanEdit = canEditTask(task, user);
    const isAssignee =
      task.assigneeId === user.id || task.assignee?._id === user.id;

    // Task fields that only creator / assigner or admin can edit
    const targetImage = image !== undefined ? image : imageUrl;
    const hasDetailFieldUpdates =
      title !== undefined ||
      description !== undefined ||
      category !== undefined ||
      priority !== undefined ||
      assigneeId !== undefined ||
      targetImage !== undefined;

    // Block non-creators/non-admins from modifying task fields
    if (hasDetailFieldUpdates && !userCanEdit) {
      return NextResponse.json(
        { error: "Only the task assigner or an admin can edit this task" },
        { status: 403 }
      );
    }

    // Allow assignee to update only task status
    if (!hasDetailFieldUpdates) {
      if (status !== undefined) {
        if (!userCanEdit && !isAssignee) {
          return NextResponse.json(
            { error: "Only the task assigner or an admin can edit this task" },
            { status: 403 }
          );
        }
      } else if (!userCanEdit && !isAssignee) {
        return NextResponse.json(
          { error: "Only the task assigner or an admin can edit this task" },
          { status: 403 }
        );
      }
    }

    const normalizedImage = normalizeTaskImage(targetImage);
    if (!normalizedImage.valid) {
      return NextResponse.json(
        { error: normalizedImage.error },
        { status: 400 }
      );
    }

    const updates: Record<string, unknown> = { updatedAt: new Date() };

    if (normalizedImage.value !== undefined) {
      updates.image = normalizedImage.value;
    }

    if (title !== undefined) {
      if (typeof title !== "string" || !title.trim()) {
        return NextResponse.json(
          { error: "Task title cannot be empty." },
          { status: 400 }
        );
      }
      updates.title = title.trim();
    }

    if (description !== undefined) {
      updates.description =
        typeof description === "string" ? description.trim() : "";
    }

    if (category !== undefined) {
      updates.category =
        typeof category === "string" && category.trim()
          ? category.trim()
          : "General";
    }

    if (priority !== undefined) {
      if (!VALID_PRIORITIES.includes(priority)) {
        return NextResponse.json({ error: "Invalid priority" }, { status: 400 });
      }
      updates.priority = priority;
    }

    if (status !== undefined) {
      if (!VALID_STATUSES.includes(status)) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }
      updates.status = status;
    }

    // `assigneeId: null` (or "") unassigns; omit the field to leave it as-is.
    if (assigneeId !== undefined) {
      if (assigneeId === null || assigneeId === "") {
        updates.assigneeId = null;
        updates.assignee = null;
        nextAssigneeId = null;
      } else {
        if (
          typeof assigneeId !== "string" ||
          !ObjectId.isValid(assigneeId) ||
          assigneeId.length !== 24
        ) {
          return NextResponse.json(
            { error: "Invalid assignee ID" },
            { status: 400 }
          );
        }
        const foundUser = await usersCol.findOne({
          _id: new ObjectId(assigneeId),
        });
        if (!foundUser) {
          return NextResponse.json({ error: "User not found" }, { status: 404 });
        }
        updates.assigneeId = foundUser._id!.toString();
        updates.assignee = {
          _id: foundUser._id!.toString(),
          name: foundUser.name,
          email: foundUser.email,
          role: foundUser.role,
          title: foundUser.title,
          avatar: foundUser.avatar,
        };
        nextAssigneeId = foundUser._id!.toString();
      }
    }

    await tasksCol.updateOne(query, { $set: updates });
    const updatedTask = await tasksCol.findOne(query);

    // Notify the new assignee only when the task actually changed hands.
    if (
      updatedTask &&
      nextAssigneeId &&
      nextAssigneeId !== previousAssigneeId &&
      nextAssigneeId !== user.id
    ) {
      await createTaskAssignmentNotification({
        recipientId: nextAssigneeId,
        recipientEmail: updatedTask.assignee?.email,
        recipientName: updatedTask.assignee?.name,
        actor: user,
        taskId: updatedTask._id!.toString(),
        taskCode: updatedTask.taskCode,
        taskTitle: updatedTask.title,
        taskDescription: updatedTask.description,
        taskCategory: updatedTask.category,
        taskPriority: updatedTask.priority,
        message: `${user.name} assigned you to task: ${updatedTask.taskCode} - ${updatedTask.title}`,
      });
    }

    return NextResponse.json({
      message: "Task updated successfully",
      task: {
        ...updatedTask,
        _id: updatedTask!._id!.toString(),
      },
    });
  } catch (err) {
    console.error("Update task error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update task" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  props: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getCurrentUser(req);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await props.params;
    const tasksCol = await getTasksCollection();

    const query = buildTaskQuery(id);

    const task = await tasksCol.findOne(query);
    if (!task) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    // Block non-creators/non-admins from deleting the task
    if (!canEditTask(task, user)) {
      return NextResponse.json(
        { error: "Only the task assigner or an admin can edit this task" },
        { status: 403 }
      );
    }

    const result = await tasksCol.deleteOne({ _id: task._id });

    if (result.deletedCount === 0) {
      return NextResponse.json({ error: "Task not found" }, { status: 404 });
    }

    // Comments only make sense in the context of their task, so remove them.
    const commentsCol = await getTaskCommentsCollection();
    await commentsCol.deleteMany({ taskId: task._id!.toString() });

    // Notifications linking to this task would lead nowhere.
    const notificationsCol = await getNotificationsCollection();
    await notificationsCol.deleteMany({ taskId: task._id!.toString() });

    return NextResponse.json({ message: "Task deleted successfully" });
  } catch (err) {
    console.error("Delete task error:", err);
    return NextResponse.json(
      { error: "Failed to delete task" },
      { status: 500 }
    );
  }
}

export const PUT = PATCH;

