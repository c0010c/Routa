import {createRequire} from 'node:module';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
const require=createRequire(join(process.env.TEMP,'routa-ai-design-render','package.json'));
const {Resvg}=require('@resvg/resvg-js');
for(const name of ['01-main','02-cards','03-states']){
  const render=new Resvg(readFileSync(new URL(`./${name}.svg`,import.meta.url)),{fitTo:{mode:'zoom',value:2},font:{fontFiles:['C:/Windows/Fonts/msyh.ttc','C:/Windows/Fonts/msyhbd.ttc'],loadSystemFonts:true}});
  writeFileSync(new URL(`./${name}.png`,import.meta.url),render.render().asPng());
  console.log(`Rendered ${name}.png`);
}
