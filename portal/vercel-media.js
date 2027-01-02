async function directContentType(file, type) {
  if (['image/jpeg', 'image/png', 'image/webp', 'video/mp4'].includes(type)) return type;
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png';
  const signature = new TextDecoder().decode(bytes);
  if (signature.startsWith('RIFF') && signature.slice(-4) === 'WEBP') return 'image/webp';
  return type;
}

export async function uploadOrderMedia(request, path, file, {direct, type = file.type} = {}) {
  if (!direct) {
    return request(path, {
      method:'POST',
      headers:{'Content-Type':type, 'X-File-Name':encodeURIComponent(file.name)},
      body:file
    });
  }
  const name = file.name;
  const contentType = await directContentType(file, type);
  const {uploadId, url} = await request(path, {
    method:'POST', json:{upload:'begin', name, type:contentType, size:file.size}
  });
  const sent = await fetch(url, {
    method:'PUT',
    headers:{'Content-Type':contentType, 'X-Content-Type':contentType, 'X-Vercel-Blob-Access':'private'},
    body:file,
    credentials:'omit',
    referrerPolicy:'no-referrer'
  });
  if (!sent.ok) throw Error('파일을 올리지 못했습니다. 다시 시도해 주세요.');
  return request(path, {method:'POST', json:{upload:'commit', uploadId, name}});
}
