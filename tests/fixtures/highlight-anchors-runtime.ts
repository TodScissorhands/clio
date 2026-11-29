import { Overlayer } from "foliate-js/overlayer.js";
import { TextLayer } from "pdfjs-dist";
import { createPdfLoadingTask } from "../../src/pdf/engine";
import { capturePdfSelection, resolvePdfAnchor } from "../../src/pdf/selectionAnchors";
import { prepareFoliateSession, applyFoliatePreferences } from "../../src/epub/foliateSession";
import { loadEpubPreferences } from "../../src/epub/preferences";
import { captureEpubSelection, resolveEpubAnchor } from "../../src/epub/selectionAnchors";
const check = (value: unknown, message: string) => { if (!value) throw Error(message); };
async function run() {
 let task=createPdfLoadingTask(new Uint8Array(await (await fetch('/status.pdf')).arrayBuffer()));
 let pdf=await task.promise;
 let page=await pdf.getPage(1);
 const layers=new Map<number,HTMLElement>();
 const render=async(scale:number)=>{
  const layer=document.createElement('div');layer.className='textLayer';document.body.replaceChildren(layer);
  const renderer=new TextLayer({textContentSource:await page.getTextContent({disableNormalization:true}),container:layer,viewport:page.getViewport({scale})});
  await renderer.render();layers.set(1,layer);return layer;
 };
 let layer=await render(1);
 const spans=layer.querySelectorAll('span');
 const node=spans[0]!.firstChild!;
 const endNode=spans[Math.min(1,spans.length-1)]!.firstChild!;
 const range=document.createRange();range.setStart(node,1);range.setEnd(endNode,Math.min(8,endNode.textContent!.length));
 const selection=document.getSelection()!;selection.removeAllRanges();selection.addRange(range);
 const captured=await capturePdfSelection(pdf,selection,layers,()=>true);
 check(captured.status==='resolved','PDF capture');
 if(captured.status!=='resolved') throw Error(JSON.stringify(captured));
 check(selection.toString()===range.toString(),'PDF selection preserved');
 const selectedText=range.toString();
 const anchor=JSON.parse(JSON.stringify(captured.value));
 layer=await render(2);
 document.body.style.width='600px';
 const restored=await resolvePdfAnchor(pdf,anchor,layers,()=>true);
 check(restored.status==='resolved' && restored.value[0].toString()===selectedText,'PDF recreated text layer');
 check((await resolvePdfAnchor(pdf,anchor,layers,()=>false)).status==='unavailable','PDF retired owner');
 await task.destroy();
 task=createPdfLoadingTask(new Uint8Array(await (await fetch('/status.pdf')).arrayBuffer()));pdf=await task.promise;page=await pdf.getPage(1);await render(1);
 check((await resolvePdfAnchor(pdf,anchor,layers,()=>true)).status==='resolved','PDF reopen');
 const second=await pdf.getPage(2);
 const secondLayer=document.createElement('div');document.body.append(secondLayer);
 await new TextLayer({textContentSource:await second.getTextContent({disableNormalization:true}),container:secondLayer,viewport:second.getViewport({scale:1})}).render();layers.set(2,secondLayer);
 const cross=document.createRange();cross.setStart(layers.get(1)!.querySelector('span')!.firstChild!,1);cross.setEnd(secondLayer.querySelector('span')!.firstChild!,3);
 selection.removeAllRanges();selection.addRange(cross);
 const multi=await capturePdfSelection(pdf,selection,layers,()=>true);
 check(multi.status==='resolved' && multi.value.segments.length===2,'PDF cross-page capture');
 if(multi.status==='resolved') check((await resolvePdfAnchor(pdf,multi.value,layers,()=>true)).status==='resolved','PDF cross-page resolution');
 layers.delete(2);
 if(multi.status==='resolved'){
  const visible=await resolvePdfAnchor(pdf,multi.value,layers,()=>true,true);
  check(visible.status==='resolved'&&visible.value.length===1,'Visible multi-page range unavailable');
  const invalid=structuredClone(multi.value);invalid.segments[1].digest='0'.repeat(64);
  check((await resolvePdfAnchor(pdf,invalid,layers,()=>true,true)).status==='unavailable','Offscreen invalid segment allowed partial painting');
 }
 check((await capturePdfSelection(pdf,selection,layers,()=>true)).status==='unavailable','PDF missing page rejected');
 anchor.segments[0].exact='invalid';check((await resolvePdfAnchor(pdf,anchor,layers,()=>true)).status==='unavailable','PDF invalid quote');
 await task.destroy();
 for(const name of (window as any).__anchorBooks ?? ['status.epub']) {
 const bytes=await (await fetch('/'+name)).arrayBuffer();
 let session=await prepareFoliateSession(new File([bytes],name));
 if(name!=='status.epub') await session.view.goTo(5);
 const content=session.view.renderer.getContents().find(c=>c.doc.body.querySelector('p'))!;
 const text=content.doc.body.querySelector('p')!.firstChild!;
 const epubRange=content.doc.createRange();epubRange.selectNodeContents(text);
 const epubSelection=content.doc.getSelection()!;epubSelection.removeAllRanges();epubSelection.addRange(epubRange);
 const epub=await captureEpubSelection(session.view,content.doc,()=>true);
 const overlayer=session.view.renderer.getContents().find(c=>c.doc===content.doc)?.overlayer;
 if(overlayer){
   overlayer.add('persistent-test',epubRange,Overlayer.highlight,{color:'#E5B94A',interactive:false});
   const rect=epubRange.getBoundingClientRect(),point={x:rect.left+rect.width/2,y:rect.top+rect.height/2};
   check(!overlayer.hitTest(point)?.[0],'Non-interactive highlight intercepted hit testing');
   overlayer.add('control-test',epubRange,Overlayer.highlight,{color:'#E5B94A'});
   check(overlayer.hitTest(point)?.[0]==='control-test','Default Foliate hit testing changed');
   overlayer.remove('control-test');overlayer.remove('persistent-test');
 }

 check(epub.status==='resolved','EPUB capture '+JSON.stringify(epub));
 if(epub.status!=='resolved') throw Error(JSON.stringify(epub));
 applyFoliatePreferences(session.view,{...loadEpubPreferences(),fontScale:150},'continuous');
 const reflow=await resolveEpubAnchor(session.view,epub.value,()=>true);
 check(reflow.status==='resolved','EPUB reflow '+JSON.stringify({reflow,anchor:epub.value}));
 session.dispose();session=await prepareFoliateSession(new File([bytes],name));
 if(name!=='status.epub') await session.view.goTo(5);
 check((await resolveEpubAnchor(session.view,JSON.parse(JSON.stringify(epub.value)),()=>true)).status==='resolved','EPUB reopening');
 check((await resolveEpubAnchor(session.view,epub.value,()=>false)).status==='unavailable','EPUB retirement');session.dispose();
 }
 return {passed:true,errors:[],books:(window as any).__anchorBooks};
}
run().then(post).catch(e=>post({passed:false,error:String(e),stack:e.stack}));
function post(value:unknown) { (window as any).webkit.messageHandlers.test.postMessage(JSON.stringify(value)); }
