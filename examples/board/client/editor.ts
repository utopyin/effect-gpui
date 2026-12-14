import { Context, Schema } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import { Subscription, UiAtom, UiSchema } from "effect/ui";
import { Gpui } from "effect-gpui";
import { labels, priorities, stages } from "../rpc.ts";
import { Draft, Focus, Stage, Write } from "./model.ts";
import {
  backdrop,
  code,
  control,
  dialog,
  dialogEdge,
  dim,
  edge,
  faint,
  family,
  gold,
  hairline,
  icon,
  ink,
  label,
  panel,
  primary,
  priority,
  stageName,
  status,
  type,
} from "./ui.ts";

const Field = Schema.Literals(["priority", "label"]);

const Session = Schema.Struct({
  draft: Schema.NullOr(Draft),
  deleting: Schema.NullOr(Schema.Int),
  failed: Schema.Boolean,
});

const closed = { draft: null, deleting: null, failed: false };

// Hot reload restores an open draft, including one hidden behind a delete
// confirmation.
export const session = Atom.make<typeof Session.Type>(closed).pipe(
  Atom.serializable({ key: "Orbit.Editor", schema: Session }),
);
const Editor = UiAtom.share(session, { name: "Editor", schema: Session });

export function openEditor(draft: Draft, failed: boolean) {
  return Editor.set({ ...closed, draft, failed });
}

export const Editing = UiAtom.share(
  Atom.make((get) => {
    const { draft, deleting } = get(session);
    return !!draft || deleting !== null;
  }),
  { name: "Editing" },
);

const Message = UiSchema.TaggedEnum({
  Draft: { title: Schema.String },
  Stage: { stage: Stage },
  Pick: { field: Field },
  Priority: { priority: Schema.Literals(priorities) },
  Label: { label: Schema.Literals(labels) },
  Submit: {},
  Cancel: {},
  Escape: {},
  Delete: { id: Schema.Int },
  Confirm: {},
  Refocus: {},
});

type H = Gpui.H<typeof Message.Type>;

export const Input = UiAtom.share(Atom.make<typeof Message.Type | undefined>(undefined), {
  name: "Input",
});
export { Message as EditorMessage };

const Event = UiSchema.TaggedEnum({
  Focus: { target: Focus },
  Save: { write: Write },
});

function valid(title: string) {
  return title.trim().length > 0 && title.trim().length <= 120;
}

export const IssueEditor = Gpui.component({
  name: "IssueEditor",
  model: Schema.Struct({ picker: Schema.NullOr(Field) }),
  message: Message,
  events: Event,
  reads: {
    editor: Editor,
  },
}).make({
  init: () => ({ picker: null }),
  // The board forwards Escape, Enter and Delete. Deliver each synchronously so
  // a key can't overwrite the previous one before the next render.
  subscriptions: () => [
    Subscription.direct<null, typeof Message.Type, AtomRegistry.AtomRegistry>(
      "native",
      undefined,
      null,
      (context, { emit }) =>
        Context.get(context, AtomRegistry.AtomRegistry).subscribe(Input.atom, (message) => {
          if (message) emit(message);
        }),
    ),
  ],
  update: ($, message) => {
    const current = $.reads.editor;
    const { draft, deleting } = current;
    const focus = (target: typeof Focus.Type) => Event.Focus({ target });

    const change = (next: typeof Session.Type, target: typeof Focus.Type) =>
      $.evolve({ picker: null }).run(Editor.set(next)).emit(focus(target));

    const edit = (draft: Draft) => change({ ...current, draft }, Focus.Title({}));

    const save = (payload: Write["payload"]) =>
      $.evolve({ picker: null })
        .run(Editor.set(closed))
        .emit(Event.Save({ write: { payload, draft } }));

    switch (message._tag) {
      case "Escape":
      case "Cancel":
        if (message._tag === "Escape" && $.model.picker)
          return $.evolve({ picker: null }).emit(focus(Focus.Title({})));

        if (deleting !== null && draft)
          return change({ ...current, deleting: null }, Focus.Title({ value: draft.title }));

        return change(closed, Focus.Workspace());
      case "Delete":
        return change({ ...current, deleting: message.id }, Focus.Workspace());
      case "Confirm":
        return deleting === null ? $.model : save({ _tag: "Delete", id: deleting });
      case "Draft":
        return draft && deleting === null && draft.title !== message.title
          ? $.run(Editor.set({ ...current, draft: { ...draft, title: message.title } }))
          : $.model;
      case "Refocus":
        return draft && deleting === null ? $.emit(focus(Focus.Title({}))) : $.model;
      case "Pick":
        return $.evolve({ picker: $.model.picker === message.field ? null : message.field }).emit(
          focus(Focus.Title({})),
        );
      case "Label":
        return draft ? edit({ ...draft, label: message.label }) : $.model;
      case "Priority":
        return draft ? edit({ ...draft, priority: message.priority }) : $.model;
      case "Stage":
        return draft ? edit({ ...draft, stage: message.stage }) : $.model;
      case "Submit": {
        if (!draft || deleting !== null || !valid(draft.title)) return $.model;

        const { id, ...fields } = draft;
        const title = fields.title.trim();

        return save(
          id === null
            ? { _tag: "Create", ...fields, title }
            : { _tag: "Update", ...fields, id, title },
        );
      }
    }
  },
  view: (h, { picker }) => {
    const { draft, deleting, failed } = h.reads.editor;

    if (draft && deleting === null) return backdrop(h).children(editor(h, draft, picker, failed));
    if (deleting !== null) return backdrop(h).children(confirmDelete(h, deleting));

    return h.div.style({ absolute: true, size: 0 });
  },
});

function confirmDelete(h: H, id: number) {
  return dialog(h, 380).children(
    h.column
      .style({ p: 18, gap: 10 })
      .children(
        h.div.style({ ...type.heading, text_size: 15 }).children(`Delete ${code(id)}?`),
        h.div.style({ text_color: dim }).children("This action cannot be undone."),
        h.row
          .style({ gap: 8, pt: 8 })
          .children(
            h.div.style({ flex_1: true }),
            control(h, "Keep", Message.Cancel()).children("Keep"),
            control(h, "Delete issue", Message.Confirm())
              .style({ bg: "#AE3B46", text_color: ink })
              .children("Delete issue"),
          ),
      ),
  );
}

function editor(h: H, form: Draft, picker: typeof Field.Type | null, failed: boolean) {
  const creating = form.id === null;
  const save = creating ? "Create issue" : "Save changes";

  const option = (active: boolean) =>
    ({
      bg: active ? "#37373D" : panel,
      border: hairline,
      border_color: active ? "#404046" : dialogEdge,
    }) as const;

  // A click on empty dialog space puts the keyboard back in the title.
  return dialog(h, 610)
    .on("mouse_up", Message.Refocus())
    .children(
      h.row
        .style({ px: 18, pt: 14, gap: 7, items_center: true, text_color: dim, ...type.title })
        .children(
          icon(h, "engineering", gold),
          "Engineering",
          icon(h, "chevron", faint, 12),
          h.div.style({ text_color: ink }).children(form.id === null ? "New issue" : code(form.id)),
          h.div.style({ flex_1: true }),
          control(h, "Close", Message.Cancel()).style({ px: 4 }).children(icon(h, "close")),
        ),
      h.column.style({ px: 18, py: 14, gap: 13 }).children(
        h.input
          .id("title")
          .label("Issue title")
          .placeholder("Issue title")
          .value(form.title)
          .on("change", (title) => Message.Draft({ title }))
          .on("submit", Message.Submit())
          .style({
            font_family: family,
            text_size: 17,
            font_weight: 500,
            text_color: ink,
            w_full: true,
            h: 34,
            py: 5,
            bg: panel,
          }),
        form.title.trim().length > 120 &&
          h.div.style({ text_color: "#FF9898" }).children("Use at most 120 characters."),
        h.row.style({ gap: 6, items_center: true, flex_wrap: true }).children(
          stages.map((stage) =>
            control(h, stage, Message.Stage({ stage }))
              .style(option(form.stage === stage))
              .children(icon(h, stage, status[stage], 14), stageName[stage]),
          ),
          control(h, "Change priority", Message.Pick({ field: "priority" }))
            .style(option(picker === "priority"))
            .children(priority(h, form.priority), form.priority, icon(h, "down", dim, 12)),
          control(h, "Change label", Message.Pick({ field: "label" }))
            .style(option(picker === "label"))
            .children(label(h, form.label), icon(h, "down", dim, 12)),
        ),
        picker &&
          h.row
            .style({
              gap: 6,
              pt: 11,
              border_t: hairline,
              border_color: edge,
              items_center: true,
              flex_wrap: true,
            })
            .children(
              picker === "priority"
                ? priorities.map((value) =>
                    control(h, value, Message.Priority({ priority: value }))
                      .style(option(form.priority === value))
                      .children(priority(h, value), value),
                  )
                : labels.map((value) =>
                    control(h, value, Message.Label({ label: value }))
                      .style(option(form.label === value))
                      .children(label(h, value)),
                  ),
            ),
        failed &&
          h.div
            .style({ text_color: "#F08B88" })
            .children("Could not save your changes. Try again."),
      ),
      h.row
        .style({
          px: 18,
          py: 12,
          gap: 8,
          items_center: true,
          border_t: hairline,
          border_color: edge,
        })
        .children(
          form.id !== null &&
            control(h, "Delete", Message.Delete({ id: form.id })).children(
              icon(h, "trash"),
              "Delete",
            ),
          h.div.style({ flex_1: true }),
          control(h, "Cancel", Message.Cancel()).children("Cancel"),
          primary(h, save, Message.Submit(), !valid(form.title)).children(save),
        ),
    );
}
