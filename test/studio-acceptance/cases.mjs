// QA-owned declarations. No templates, model responses or calculation code from the product.
const field = (key,label,type='text',extra={}) => ({key,label,type,...extra});
const num = (key,label,unit,extra={}) => field(key,label,'number',{unit,...extra});
const view = (key,title,kind,table,extra={}) => ({key,title,kind,table,...extra});
export const mine = {
  version:3,name:'核算台',
  tables:[
    {key:'ore',label:'售价',primary:'code',fields:[field('code','代码'),num('unitPrice','单价','币/件')]},
    {key:'layer',label:'矿层',primary:'depth',fields:[num('depth','深度','米'),field('oreId','矿种'),num('pieces','件数','件'),num('cost','成本','币'),
      num('net','净收益','币',{formula:'pieces * lookup(ore.code,oreId,ore.unitPrice) - cost'})]},
  ],
  views:[view('edit','调价','table','ore'),view('detail','矿层','table','layer'),view('summary','当前收益','metrics','layer',{fields:['net']}),
    view('curve','实测收益','chart','layer',{x:'depth',series:[{field:'net',kind:'line'}]})],
};
export const mineData = {
  ore:[{_id:'fe',code:'fe',unitPrice:0},{_id:'cu',code:'cu',unitPrice:5},{_id:'ni',code:'ni',unitPrice:null}],
  layer:[{_id:'s1',depth:5,oreId:'cu',pieces:3,cost:4},{_id:'s2',depth:11,oreId:'fe',pieces:2,cost:1},
    {_id:'s3',depth:15,oreId:'cu',pieces:7,cost:2},{_id:'s4',depth:19,oreId:'ni',pieces:9,cost:3}],
};
export const tweak = {type:'edit',table:'ore',id:'cu',field:'unitPrice',value:6};
export const press = {
  version:3,name:'出版台',
  tables:[{key:'people',label:'作者',primary:'ref',fields:[field('ref','编号'),field('name','姓名')]},
    {key:'articles',label:'稿件',primary:'code',fields:[field('code','稿号'),field('ref','作者编号'),field('title','标题'),field('body','正文','longtext'),
      field('stage','审稿','enum',{options:['初稿','待审','通过'],default:'初稿',transitions:[['初稿','待审'],['待审','通过']]}),
      field('author','作者','text',{formula:'lookup(people.ref,ref,people.name)'})]}],
  views:[view('peopleView','签约作者','list','people',{labelField:'name'}),
    view('articlesView','作者稿件','list','articles',{labelField:'title',link:{table:'people',field:'ref',target:'ref'}}),
    view('writing','编辑','text','articles',{fields:['body']}),view('statusView','审核','board','articles',{group:'stage',labelField:'title'})],
};
