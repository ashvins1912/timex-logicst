// Keep large mobile uploads below the function request limit after base64 encoding.
async function prepareImageUpload(file) {
  if (!file || !file.size || file.size > 5 * 1024 * 1024)
    throw Error("Select a file up to 5 MB.");
  if (file.size <= 3000000 || !["image/jpeg", "image/png"].includes(file.type))
    return file;
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.8),
    );
    if (!blob || blob.size > 3000000)
      throw Error("Please choose a smaller image.");
    return new File([blob], file.name, { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}
