import { useState } from "react";
import { Button, Field, Textarea } from "../../components/index.ts";
import { Modal } from "../../lib/Modal.tsx";

export function SteeringPrompt({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field label="Steering prompt (optional)">
      {(control) => (
        <Textarea
          {...control}
          rows={3}
          style={{ minHeight: "var(--target)" }}
          value={value}
          placeholder="What should the agent focus on first?"
          onChange={(event) => {
            onChange(event.currentTarget.value);
          }}
        />
      )}
    </Field>
  );
}

/** For direct actions that have neither a task picker nor a launcher menu. */
export function SteeringDialog({
  taskId,
  title,
  resume,
  onSubmit,
  onClose,
}: {
  taskId: string;
  title: string;
  resume: boolean;
  onSubmit: (steering: string) => void;
  onClose: () => void;
}) {
  const [steering, setSteering] = useState("");
  const verb = resume ? "Resume agent" : "Start agent";
  return (
    <Modal
      title={`${verb} for ${taskId}`}
      sentence={title}
      onClose={onClose}
      onSubmit={() => {
        onClose();
        onSubmit(steering.trim());
      }}
      buttons={<Button type="submit">{verb}</Button>}
    >
      <SteeringPrompt value={steering} onChange={setSteering} />
    </Modal>
  );
}
