import base64
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch(executable_path='/usr/bin/google-chrome',args=['--no-sandbox'])
    pg=b.new_page(viewport={'width':1024,'height':1024},device_scale_factor=2)
    errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://127.0.0.1:5199/?debug'); pg.wait_for_timeout(1500)
    data=pg.evaluate("""async()=>{
      const {Renderer}=await import('/src/render/Renderer.js');
      const {ParticleSystem}=await import('/src/dandelion/ParticleSystem.js');
      const {generateLayout}=await import('/src/dandelion/DandelionSystem.js');
      const {loadAssets}=await import('/src/utils/assets.js');
      const {TUNING}=await import('/src/config.js');
      
      const imgs=await loadAssets();
      const c=document.createElement('canvas');
      c.style.cssText='position:fixed;left:0;top:0;width:1024px;height:1024px;z-index:99999;pointer-events:none';
      document.body.appendChild(c);
      const r=new Renderer(c,imgs,{transparent:true,noStemFade:true,cxRatio:0.5,plantHeight:0.93,bottomRatio:0.965});
      r.setMaxDpr(2); r.resize();
      const ps=new ParticleSystem(generateLayout(TUNING.seedCount));
      r.render(ps);
      return c.toDataURL('image/png');
    }""")
    open('/tmp/dandelion_full.png','wb').write(base64.b64decode(data.split(',')[1]))
    print(errs)
    b.close()
