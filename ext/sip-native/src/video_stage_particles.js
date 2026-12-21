/**
 * [INPUT]: 作者用三个固定乱数和序号给出两端坐标、颜色与可选弧线控制点。
 * [OUTPUT]: particles 构造可跳帧的立体点群。绘制函数接受二维画笔、进度和机位。
 * [POS]: 自由舞台按需共用一张离屏画布。二维回退先按编号分层抽样，再裁剪可见区域，防止边缘闪烁。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
(() => {
  let painter;
  const clamp=(v,lo,hi)=>Math.min(hi,Math.max(lo,v));
  const unit=v=>clamp(Number.isFinite(v)?v:0,0,1);

  // 半径在屏幕空间求值。离焦使光斑变大，同时按面积衰减亮度。
  function graphics() {
    const surface=document.createElement('canvas');
    const gl=surface.getContext('webgl2',{antialias:false,depth:false,preserveDrawingBuffer:true});
    if(!gl)return null;
    const program=gl.createProgram();
    function attach(kind,source) {
      const shader=gl.createShader(kind);
      gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+source);
      gl.compileShader(shader);
      gl.attachShader(program,shader);
      gl.deleteShader(shader);
    }
    attach(gl.VERTEX_SHADER,
      'layout(location=0) in vec3 spot; layout(location=1) in vec4 rgba; out vec4 light;'+
      'void main(){gl_Position=vec4(spot.x,-spot.y,0.,1.);gl_PointSize=spot.z;light=rgba;}');
    attach(gl.FRAGMENT_SHADER,
      'in vec4 light;out vec4 ink;void main(){vec2 p=2.*gl_PointCoord-1.;'+
      'float a=light.a*max(0.,1.-dot(p,p));ink=vec4(light.rgb*a,a);}');
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))return null;
    gl.useProgram(program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE,gl.ONE);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.enableVertexAttribArray(0);gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(0,3,gl.FLOAT,false,28,0);
    gl.vertexAttribPointer(1,4,gl.FLOAT,false,28,12);
    return (points,count,side)=>{
      if(gl.isContextLost())return null;
      if(surface.width!==side||surface.height!==side){
        surface.width=side;surface.height=side;
        gl.viewport(0,0,side,side);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bufferData(gl.ARRAY_BUFFER,points,gl.STREAM_DRAW,0,count*7);
      gl.drawArrays(gl.POINTS,0,count);
      return gl.isContextLost()||gl.getError()!==gl.NO_ERROR?null:surface;
    };
  }
  function drawLayer(ctx,points,count,scale,side) {
    if(!count)return true;
    try {
      if(!painter)painter=graphics();
      const layer=painter?.(points,count,side);
      if(layer){ctx.drawImage(layer,-scale,-scale,2*scale,2*scale);return true;}
    }catch{}
    painter=null;
    return false;
  }
  function drawFlat(ctx,points,count,scale,side,gain) {
    const opacity=ctx.globalAlpha,channel=value=>Math.round(value*255);
    for(let i=0;i<count*7;i+=7){
      const x=points[i]*scale,y=points[i+1]*scale,r=points[i+2]*scale/side;
      ctx.fillStyle='rgb('+channel(points[i+3])+','+channel(points[i+4])+','+channel(points[i+5])+')';
      ctx.globalAlpha=opacity*unit(points[i+6]*gain*.68);
      ctx.fillRect(x-r,y-r,2*r,2*r);
    }
  }

  return function particles(sample,count=24000) {
    if(typeof sample!=='function')throw new TypeError('particles 需要坐标函数');
    const n=clamp(Math.floor(Number.isFinite(count)?count:24000),0,80000);
    const data=new Float32Array(n*12),points=new Float32Array(n*7);
    let seed=4381;
    const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
    for(let i=0;i<n;i++){
      const v=sample(rand(),rand(),rand(),i);
      if(!v||![6,7,10].includes(v.length)||!Array.from(v).every(Number.isFinite))
        throw new TypeError('particles 返回 [x,y,z,X,Y,Z,0xffcc88]，末尾可加控制点 cx,cy,cz');
      const k=i*12,c=v[6]??0xffffff;
      for(let j=0;j<6;j++)data[k+j]=v[j];
      for(let j=0;j<3;j++){
        data[k+6+j]=v[7+j]??(v[j]+v[j+3])*.5;
        data[k+9+j]=((c>>(16-j*8))&255)/255;
      }
    }
    // 画稿常按奇偶号交替画两侧。固定间隔会整侧漏画，每一小段只在初始化选一次。
    const limit=Math.min(n,8000),subset=n>limit?new Uint32Array(limit):null;
    if(subset){
      for(let slot=1;slot<limit;slot++){
        const from=Math.floor(slot*n/limit),end=Math.floor((slot+1)*n/limit);
        subset[slot]=from+Math.floor(rand()*(end-from));
      }
    }
    return (ctx,progress,options={})=>{
      const {width,height}=ctx.canvas;
      const {x=width*.5,y=height*.5,scale=Math.min(width,height)*.5,
        yaw=0,tilt=0,roll=0,size=2,focus=0,blur=0}=options;
      if(![x,y,scale,yaw,tilt,roll,size,focus,blur].every(Number.isFinite)||scale<=0||size<=0)return;
      const side=clamp(Math.min(width,height),256,1600);
      const a=unit(progress),b=1-a,c=b*b,d=2*a*b,e=a*a;
      const cy=Math.cos(yaw),sy=Math.sin(yaw),ct=Math.cos(tilt),st=Math.sin(tilt);
      const cr=Math.cos(roll),sr=Math.sin(roll);
      function project(indices) {
        const count=indices?indices.length:n;
        let len=0;
        for(let slot=0;slot<count;slot++){
          const i=(indices?indices[slot]:slot)*12;
          const px=c*data[i]+d*data[i+6]+e*data[i+3];
          const py=c*data[i+1]+d*data[i+7]+e*data[i+4];
          const pz=c*data[i+2]+d*data[i+8]+e*data[i+5];
          const h=px*cy-pz*sy,z=px*sy+pz*cy;
          const v=py*ct-z*st,depth=py*st+z*ct;
          if(depth>=2.95)continue;
          const k=3/(3-depth),u=(h*cr-v*sr)*k,w=(h*sr+v*cr)*k;
          if(!(Math.abs(u)<=1&&Math.abs(w)<=1))continue;
          const sharp=clamp(size*k*side/1080,.5,32);
          const r=clamp(sharp+Math.max(0,blur)*Math.abs(depth-focus)*side/1080,1,48);
          const j=len++*7;
          points[j]=u;points[j+1]=w;points[j+2]=r;
          points[j+3]=data[i+9];points[j+4]=data[i+10];points[j+5]=data[i+11];
          points[j+6]=(sharp/r)**2;
        }
        return len;
      }
      if(!n)return;
      ctx.save();
      try {
        ctx.translate(x,y);
        ctx.globalCompositeOperation='lighter';
        if(painter!==null&&drawLayer(ctx,points,project(),scale,side))return;
        // 只按原始编号限量。先裁剪再抽样会让一个出画的点改变整片星群。
        drawFlat(ctx,points,project(subset),scale,side,n/limit);
      } finally {ctx.restore();}
    };
  };
})()
