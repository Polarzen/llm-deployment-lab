import React, { useEffect, useRef, useState } from "react";

type Props = {
  axis: "x" | "y";
  className: string;
  label: string;
  controls: string;
  variable: string;
  direction?: 1 | -1;
  outer?: boolean;
  min: number;
  max: (size: number) => number;
};

export function WorkspaceSplitter({axis,className,label,controls,variable,direction=1,outer,min,max}:Props) {
  const drag = useRef<{ id: number; origin: number; size: number } | null>(null);
  const vertical = axis === "x";
  const handleRef=useRef<HTMLDivElement>(null);
  const [percent,setPercent]=useState(0);
  const measure = (element: Element) => vertical ? element.getBoundingClientRect().width : element.getBoundingClientRect().height;
  useEffect(()=>{
    const handle=handleRef.current, panel=document.getElementById(controls);
    const parent=outer?handle?.closest("main"):handle?.parentElement;
    if(!panel||!parent)return;
    const observer=new ResizeObserver(()=>{
      const size=vertical?parent.clientWidth:parent.clientHeight;
      const part=vertical?panel.offsetWidth:panel.offsetHeight;
      if(size>0)setPercent(Math.min(100,Math.round(100*part/size)));
    });
    observer.observe(panel);
    observer.observe(parent);
    return ()=>observer.disconnect();
  },[outer,controls,vertical]);
  const container = (handle: HTMLElement) => outer ? handle.closest("main") : handle.parentElement;
  const current = () => {const panel=document.getElementById(controls);return panel?measure(panel):0;};
  const resize = (handle: HTMLElement, size: number) => {
    const parent = container(handle);
    if (parent) parent.style.setProperty(variable, Math.round(Math.max(min,Math.min(max(measure(parent)),size)))+"px");
  };
  const coordinate = (e: React.PointerEvent) => vertical ? e.clientX : e.clientY;
  return <div ref={handleRef} role="separator" tabIndex={0} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={label} aria-controls={controls}
    aria-orientation={vertical?"vertical":"horizontal"} className={"pane-splitter "+className}
    title={label+"：拖动或使用方向键，双击复位"}
    onPointerDown={e=>{
      if(e.button!==0||!e.isPrimary)return;
      e.preventDefault();
      e.currentTarget.focus({preventScroll:true});
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current={id:e.pointerId,origin:coordinate(e),size:current()};
    }}
    onPointerMove={e=>{
      const start=drag.current;
      if(start?.id===e.pointerId)resize(e.currentTarget,start.size+direction*(coordinate(e)-start.origin));
    }}
    onLostPointerCapture={()=>{drag.current=null;}}
    onDoubleClick={e=>container(e.currentTarget)?.style.removeProperty(variable)}
    onKeyDown={e=>{
      const negative=vertical?"ArrowLeft":"ArrowUp", positive=vertical?"ArrowRight":"ArrowDown";
      if(![negative,positive,"Home","End"].includes(e.key))return;
      e.preventDefault();
      const signed=(e.key===negative?-1:1)*direction;
      resize(e.currentTarget,e.key==="Home"?min:e.key==="End"?Infinity:current()+signed*(e.shiftKey?32:12));
    }}/>;
}
