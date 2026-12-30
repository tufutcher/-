// Standard uncompressed ZIP (UTF-8 filenames, CRC32). PNG is already compressed.
const encoder=new TextEncoder();
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(bytes){let c=0xffffffff;for(const v of bytes)c=crcTable[(c^v)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function block(size,write){const b=new Uint8Array(size);write(new DataView(b.buffer));return b;}
export async function makeAnnualZip(files){
  if(files.length>65535)throw new Error("文件数量超出ZIP限制");
  let offset=0,centralSize=0;const chunks=[],directory=[];
  for(const file of files){
    const name=encoder.encode(file.name),bytes=new Uint8Array(await file.blob.arrayBuffer()),n=bytes.length,crc=crc32(bytes);
    if(offset+n+name.length+30>0xffffffff||name.length>65535)throw new Error("压缩包超过4GB，请分批导出");
    const local=block(30,v=>{v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,0x5c21,true);v.setUint32(14,crc,true);v.setUint32(18,n,true);v.setUint32(22,n,true);v.setUint16(26,name.length,true);});
    const central=block(46,v=>{v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x800,true);v.setUint16(14,0x5c21,true);v.setUint32(16,crc,true);v.setUint32(20,n,true);v.setUint32(24,n,true);v.setUint16(28,name.length,true);v.setUint32(42,offset,true);});
    chunks.push(local,name,file.blob);directory.push(central,name);offset+=local.length+name.length+n;centralSize+=central.length+name.length;
  }
  if(offset+centralSize>0xffffffff)throw new Error("压缩包超过4GB，请分批导出");
  const end=block(22,v=>{v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,centralSize,true);v.setUint32(16,offset,true);});
  return new Blob([...chunks,...directory,end],{type:"application/zip"});
}
