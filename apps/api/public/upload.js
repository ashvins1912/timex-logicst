// Keep large mobile uploads below the function request limit after base64 encoding.
async function prepareImageUpload(file) {
  if (!file || !file.size || file.size > 5 * 1024 * 1024)
    throw Error("Select a file up to 5 MB.");
  if (!["application/pdf","image/jpeg","image/png"].includes(file.type))
    throw Error("Select a PDF, JPEG or PNG.");
  if (file.size <= 3000000) return file;
  if (file.type === "application/pdf") throw Error("PDFs must be 3 MB or smaller. Compress the PDF before uploading.");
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

// Download authenticated ranges, including records saved before the 3 MB limit.
// Every range is authorized independently and If-Match prevents mixed file versions.
async function downloadPrivateAttachment(href) {
  const chunks=[]; let offset=0,total=null,etag=null,filename="timex-document";
  do {
    const headers={Range:"bytes="+offset+"-"+(offset+2499999)};
    if(etag)headers["If-Match"]=etag;
    const response=await fetch(href,{credentials:"same-origin",cache:"no-store",headers});
    if(response.status!==206)throw Error("Download unavailable or file changed. Refresh and try again.");
    const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range")||"");
    const nextTag=response.headers.get("ETag");
    if(!m||!nextTag||Number(m[1])!==offset||Number(m[2])<offset||Number(m[2])-offset+1>2500000||Number(m[3])>5*1024*1024||Number(m[2])>=Number(m[3])||(etag&&etag!==nextTag)||(total!==null&&total!==Number(m[3])))throw Error("Invalid document download.");
    total=Number(m[3]);etag=nextTag;
    const chunk=await response.arrayBuffer();
    if(chunk.byteLength!==Number(m[2])-offset+1)throw Error("Incomplete download.");
    chunks.push(chunk);offset=Number(m[2])+1;
    const name=/filename="([A-Za-z0-9_.-]+)"/.exec(response.headers.get("Content-Disposition")||"");
    if(name)filename=name[1];
  }while(offset<total);
  const url=URL.createObjectURL(new Blob(chunks,{type:"application/octet-stream"}));
  const a=document.createElement("a");a.href=url;a.download=filename;document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}
function wirePrivateDownload(anchor){
  anchor.onclick=async event=>{
    event.preventDefault();if(anchor.dataset.downloading==="1")return;
    anchor.dataset.downloading="1";
    try{await downloadPrivateAttachment(anchor.href);}catch(error){alert(error.message);}
    finally{delete anchor.dataset.downloading;}
  };
}
