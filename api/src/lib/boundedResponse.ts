export async function bounded(response:Response,max=2000000):Promise<string>{
 if(!response.ok)throw new Error('HTTP '+response.status);
 const reader=response.body?.getReader();if(!reader)throw new Error('Пустой ответ');
 let size=0;const parts:Uint8Array[]=[];
 try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>max)throw new Error('Ответ слишком большой');parts.push(value);}}finally{await reader.cancel();}
 const data=new Uint8Array(size);let offset=0;for(const p of parts){data.set(p,offset);offset+=p.length;}return new TextDecoder().decode(data);
}
