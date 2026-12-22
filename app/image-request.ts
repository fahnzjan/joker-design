// Send intent only. The backend owns provider fields, size and image encoding.
type Selection = { model: string; prompt: string; option: string; ratio: string };

export function imageBody({ model, prompt, option, ratio }: Selection, image?: Blob) {
  const fields = { model, prompt, option, n: 1, ...(ratio ? { ratio } : {}) };
  if (!image) return JSON.stringify(fields);
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
  form.set("image", image, "reference." + image.type.split("/")[1]);
  return form;
}
