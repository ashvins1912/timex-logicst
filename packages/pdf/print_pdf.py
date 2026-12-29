"""Server-side print generator. Input JSON only, output PDF to stdout."""
import io, json, os, re, sys, html
from pathlib import Path
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4, A5, landscape
from reportlab.lib.units import mm
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Table, TableStyle, Spacer, Image, Flowable, KeepTogether, PageBreak
from reportlab.graphics.barcode import code128
from PIL import Image as PILImage, ImageDraw, ImageFont, ImageOps, features

GOLD=colors.HexColor('#a46d35')
INK=colors.HexColor('#25241f')
GRAY=colors.HexColor('#55534e')
LINE=colors.HexColor('#d7d2cb')
PAPER=colors.HexColor('#f5f2ed')
_HERE=Path(__file__).resolve().parent
LOGO=next((p for p in [_HERE/'public/assets/timex-logo.jpg', _HERE.parents[1]/'apps/api/public/assets/timex-logo.jpg'] if p.exists()), _HERE.parents[1]/'apps/api/public/assets/timex-logo.jpg')
DEVFONT=os.environ.get('TIMEX_DEVANAGARI_FONT','/usr/share/fonts/truetype/noto/NotoSansDevanagari-Regular.ttf')
def cash(v): return 'INR '+f'{int(v or 0)/100:,.2f}'
def kg(v): return f'{int(v or 0)/1000:,.3f}'
def clean(v): return str(v if v is not None and v!='' else '-').replace('\r',' ').replace('\n',' ')
def needs_hindi(s): return bool(re.search(r'[\u0900-\u097f]',s))
class HindiText(Flowable):
    """Shape Hindi with Pillow/RAQM; rasterize only the mixed-script field."""
    def __init__(self,s,size=9):
        super().__init__();self.s=s;self.size=size
    def wrap(self,w,h):
        if not features.check('raqm') or not Path(DEVFONT).exists():
            raise ValueError('Hindi PDF fields require RAQM and a Devanagari font.')
        scale=4
        font=ImageFont.truetype(DEVFONT,max(1,round(self.size*scale)),layout_engine=ImageFont.Layout.RAQM)
        limit=max(20,int(w*scale)); lines=[];line=''
        for word in self.s.split():
            candidate=(line+' '+word).strip()
            if font.getlength(candidate)<=limit: line=candidate;continue
            if line:lines.append(line);line=''
            # Break exceptionally long tokens at whitespace where possible. Hindi clusters stay intact.
            if font.getlength(word)>limit:
                smaller=font
                while smaller.getlength(word)>limit and smaller.size>12:smaller=ImageFont.truetype(DEVFONT,smaller.size-1,layout_engine=ImageFont.Layout.RAQM)
                if smaller.getlength(word)>limit:raise ValueError('A print field is too long to fit.')
                lines.append((word,smaller))
            else:line=word
        if line:lines.append(line)
        if not lines:lines=['-']
        pitch=round(self.size*scale*1.65)
        im=PILImage.new('RGB',(limit,pitch*len(lines)),'white'); draw=ImageDraw.Draw(im)
        for i,item in enumerate(lines):
            value,f=item if isinstance(item,tuple) else (item,font)
            draw.text((0,i*pitch+1),value,font=f,fill='#25241f',anchor='lt')
        out=io.BytesIO();im.save(out,format='PNG');out.seek(0);self.buffer=out;self.width=w;self.height=im.height/scale
        return self.width,self.height
    def draw(self):
        from reportlab.lib.utils import ImageReader
        self.canv.drawImage(ImageReader(self.buffer),0,0,width=self.width,height=self.height)
def p(v,size=9,bold=False,color=INK,align=0):
    s=clean(v)
    if needs_hindi(s):
        if any(ord(ch)>255 and not ('\u0900'<=ch<='\u097f') and ch not in '·–—₹\u200c\u200d' for ch in s):raise ValueError('Unsupported script in print field.')
        return HindiText(s,size)
    # Base PDF font supports English/Latin text. Never replace unsupported characters silently.
    s=s.replace('₹','INR ').replace('–','-').replace('—','-').replace('·',' / ')
    if any(ord(ch)>255 for ch in s):raise ValueError('Unsupported script in print field.')
    return Paragraph(html.escape(s),ParagraphStyle('value',fontName='Helvetica-Bold' if bold else 'Helvetica',fontSize=size,leading=size*1.35,textColor=color,alignment=align,splitLongWords=1,spaceAfter=0))
def table(rows,widths,header=False,padding=5):
    t=Table(rows,colWidths=widths,repeatRows=1 if header else 0,hAlign='LEFT')
    rules=[('VALIGN',(0,0),(-1,-1),'TOP'),('LEFTPADDING',(0,0),(-1,-1),padding),('RIGHTPADDING',(0,0),(-1,-1),padding),('TOPPADDING',(0,0),(-1,-1),padding),('BOTTOMPADDING',(0,0),(-1,-1),padding),('GRID',(0,0),(-1,-1),.45,LINE)]
    if header:rules += [('BACKGROUND',(0,0),(-1,0),PAPER)]
    t.setStyle(TableStyle(rules));return t
def brand(width,kind,thermal=False):
    buf=io.BytesIO()
    im=PILImage.open(LOGO)
    if thermal:im=ImageOps.grayscale(im)
    im.save(buf,format='JPEG',quality=90);buf.seek(0)
    size=15*mm if thermal else 19*mm
    t=Table([[Image(buf,width=size,height=size),[p('TimeX Logistics',14 if thermal else 19,True),p(kind,9 if thermal else 12,True,GRAY)]]],colWidths=[size+3*mm,width-size-3*mm],hAlign='LEFT')
    t.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'MIDDLE'),('LEFTPADDING',(0,0),(-1,-1),0),('RIGHTPADDING',(0,0),(-1,-1),0),('TOPPADDING',(0,0),(-1,-1),0),('BOTTOMPADDING',(0,0),(-1,-1),0)]))
    return t
def party(s):
    try:return json.loads(s)
    except:return {}
def party_text(data):
    return [p(data.get('name'),10,True),p((data.get('code') or '')+' / '+(data.get('city') or ''),8,color=GRAY),p(data.get('address'),8),p('Phone: '+clean(data.get('phone')),8),p('GSTIN: '+clean(data.get('gstin')),8)]
def bilty_story(b,w,thermal,compact=False):
    size=8 if thermal or compact else 9; pad=2 if compact else 4; gap=3 if compact else 6; s=[brand(w,'CONSIGNMENT NOTE / BILTY',thermal),Spacer(1,gap),p('BILTY NO. '+str(b['bilty_no']),16,True),p('Booking date: '+b['booked_on']+' | Revision '+str(b['revision']),size),Spacer(1,5)]
    barcode=code128.Code128(str(b['bilty_no']),barWidth=.4*mm if not thermal else .32*mm,barHeight=12*mm if not thermal else 9*mm,humanReadable=True)
    if barcode.width>w:barcode=code128.Code128(str(b['bilty_no']),barWidth=.22*mm,barHeight=8*mm,humanReadable=True)
    s.extend([barcode,Spacer(1,gap)])
    route=[('Booking branch',b['branch_code']+' / '+b['branch_name']),('Delivery city',b['destination']),('Vehicle',b.get('trip',{}).get('vehicle_registration') if b.get('trip') else b.get('vehicle_registration')),('Manifest','M-'+str(b['trip']['manifest_no']).zfill(6) if b.get('trip') else '-'),('Status',b.get('display_status',b['status']))]
    s.append(table([[p(k,size,True),p(v,size)] for k,v in route],[w*.35,w*.65],padding=pad));s.append(Spacer(1,gap))
    fro=party_text(party(b['consignor_snapshot']));to=party_text(party(b['consignee_snapshot']))
    if thermal:
        for label,content in [('CONSIGNOR',fro),('CONSIGNEE',to)]:s.extend([table([[p(label,size,True)],[content]],[w],padding=4),Spacer(1,4)])
    else:s.extend([table([[p('CONSIGNOR',size,True),p('CONSIGNEE',size,True)],[fro,to]],[w/2,w/2],padding=3 if compact else 6),Spacer(1,gap)])
    pairs=[('Goods',b['goods']),('NAG / packages',b['nag']),('Weight (kg)',kg(b['weight_grams'])),('Payment mode',b.get('courier_family') or b['payment_mode'])]
    hidden=b.get('credit_amount_hidden');pending=b.get('credit_pricing_pending');courier=b['payment_mode']=='COURIER'
    if not hidden and not pending and not courier:
        pairs.extend([('Rate basis',b['rate_mode']),('Rate',cash(b['rate_paise'])),('Freight',cash(b['freight_paise'])),('Other charges',cash(b['other_paise']))])
        if b.get('credit_rate_snapshot'):
            quote=json.loads(b['credit_rate_snapshot']);pairs.append(('Minimum freight',cash(quote['minimumPaise'])))
    total='Rate pending' if courier else 'Owner only' if hidden else 'Pending Owner pricing' if pending else cash(b['amount_paise'])
    s.append(table([[p(k,size,True),p(v,size)] for k,v in pairs]+[[p('TOTAL (excl. GST)',size,True),p(total,size+1,True)]],[w*.44,w*.56],padding=pad))
    s.extend([Spacer(1,5),p('Payment mode is not a payment receipt. GST invoice not included.',7,color=GRAY),Spacer(1,5 if compact else 12),p('Prepared by: '+b['created_by'],size),Spacer(1,4 if compact else 9),p('Authorized signature __________________',size)])
    return s
def manifest_story(d,w):
    m=d['manifest'];items=d['items'];s=[brand(w,'VEHICLE MANIFEST'),Spacer(1,7),p('MANIFEST M-'+str(m['manifest_no']).zfill(6)+'  /  '+m['status'],16,True),p('Manifest date: '+m['manifest_date'],9),Spacer(1,5)]
    if m.get('location_scoped'): s.extend([p('AUTHORIZED LOCATIONS / OWN BOOKINGS ONLY - NOT THE FULL VEHICLE MANIFEST',9,True),Spacer(1,4)])
    s.append(table([[p('Origin branch',9,True),p(m['origin_name']),p('Destination branch',9,True),p(m['destination_name'])],
       [p('Vehicle',9,True),p(m['vehicle_registration']),p('Driver',9,True),p(m['driver_name']+' / '+clean(m['driver_phone']))],
       [p('Created (UTC)',9,True),p(m['created_at']),p('Dispatch / received (UTC)',9,True),p(clean(m['dispatched_at'])+' / '+clean(m['received_at']))],
       [p('Capacity (kg)',9,True),p(kg(m['capacity_grams'])),p('Remarks',9,True),p(m['remarks'])]],[w*.15,w*.35,w*.17,w*.33]))
    s.append(Spacer(1,9))
    headers=['Bilty','Consignor / Consignee','Delivery city / Goods','NAG','Weight kg','Payment','Amount excl. GST','Scan status']
    fractions=[.08,.22,.20,.06,.10,.09,.14,.11]
    rows=[[p(x,8,True) for x in headers]]
    for i in items:
        status='Cancelled' if i['released'] else ('Inscan '+str(i.get('received_nag',i['nag']))+'/'+str(i['nag'])+'; dmg '+str(i.get('damaged_nag',0))) if i['inscan_at'] else 'Outscan' if i['outscan_at'] else 'Loaded' if i['loaded_at'] else 'Pending'
        rows.append([p(i['bilty_no'],8,True),[p(i['consignor_name'],8),p(i['consignee_name'],8)], [p(i['destination'],8),p(i['goods'],8)],p(i['nag'],8),p(kg(i['weight_grams']),8),p(i['payment_mode'],8),p('Rate pending' if i['payment_mode']=='COURIER' else 'Owner only' if i.get('credit_amount_hidden') else 'Pending' if i.get('credit_pricing_pending') else cash(i['amount_paise']),8),p(status,8)])
    s.append(table(rows,[w*f for f in fractions],True,4));s.append(Spacer(1,7))
    total_nag=sum(i['nag'] for i in items);total_kg=sum(i['weight_grams'] for i in items)
    amount_summary='Restricted / pending pricing' if any(i.get('credit_amount_hidden') or i.get('credit_pricing_pending') or i['payment_mode']=='COURIER' for i in items) else cash(sum(i['amount_paise'] for i in items))
    s.append(KeepTogether([p(f'{"Visible" if m.get("location_scoped") else "Total"} bilties: {len(items)}  |  NAG: {total_nag}  |  Weight: {kg(total_kg)} kg  |  Amount: {amount_summary} (excl. GST)',10,True),
       Spacer(1,5),p('Loaded: '+str(sum(bool(i['loaded_at']) for i in items))+'  |  Outscan: '+str(sum(bool(i['outscan_at']) for i in items))+'  |  Inscan: '+str(sum(bool(i['inscan_at']) for i in items)),9),
       Spacer(1,15),p('Location-wise reference copy; use full authorized vehicle manifest for dispatch.' if m.get('location_scoped') else 'Loading clerk __________________     Driver __________________     Receiving branch __________________',9)]))
    return s
def indian_words(n):
    if n < 0: return 'Minus '+indian_words(-n)
    ones=['Zero','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen']
    tens=['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety']
    if n<20:return ones[n]
    if n<100:return tens[n//10]+(' '+ones[n%10] if n%10 else '')
    for divisor,label in [(10000000,'Crore'),(100000,'Lakh'),(1000,'Thousand'),(100,'Hundred')]:
        if n>=divisor:return indian_words(n//divisor)+' '+label+(' '+indian_words(n%divisor) if n%divisor else '')
def rupee_words(paise):
    r,paisa=divmod(int(paise),100)
    return 'Rupees '+indian_words(r)+(' and '+indian_words(paisa)+' Paise' if paisa else '')+' Only'
def invoice_groups(items,is_courier):
    groups={}
    for x in items:
        if is_courier:
            r=x['courier_rate_snapshot'];key=(r['location'],r['rate_paise'],r['minimum_paise'])
        else:key=(x['destination'],x['payment_mode'])
        g=groups.setdefault(key,{'nag':0,'grams':0,'amount':0,'count':0,'rates':set()})
        g['nag']+=x['nag'];g['grams']+=x['weight_grams'];g['amount']+=x['amount_paise'];g['count']+=1
        if not is_courier:g['rates'].add(x.get('rate_paise') if x.get('rate_mode')=='NAG' and x.get('other_paise')==0 and x.get('rate_paise',0)*x['nag']==x['amount_paise'] else None)
    result=[]
    for key,g in sorted(groups.items()):
        if is_courier: label,rate,minimum=key;rate_label=cash(rate)+' / kg';min_label=cash(minimum)
        else:
            label,mode=key
            rate_label=cash(next(iter(g['rates'])))+' / NAG' if len(g['rates'])==1 and None not in g['rates'] else 'Actual'
            label=label+' / '+mode;min_label='-'
        result.append(dict(g,label=label,rate_label=rate_label,min_label=min_label))
    return result
def invoice_story(d,w):
    i=d['invoice'];supplier=json.loads(i['supplier_snapshot']);party=json.loads(i['party_snapshot']);items=d['items']
    modes={x.get('payment_mode') for x in items}
    is_courier=bool(items) and all(x.get('courier_rate_snapshot') for x in items)
    label=('BILL OF SUPPLY' if i['tax_mode']=='EXEMPT' else 'TAX INVOICE')+(' / COURIER BILL' if is_courier else ' / CREDIT BILL' if modes=={'CREDIT'} else ' / FREIGHT BILL')
    groups=invoice_groups(items,is_courier)
    values=[('Total taxable value',i['base_paise'])]
    values.extend((k.upper(),i[k]) for k in ['cgst','sgst','utgst','igst'] if i[k])
    if not any(i[k] for k in ['cgst','sgst','utgst','igst']):values.append(('GST collected',0))
    rounded=bool(supplier.get('round_invoice',0)) or bool(i.get('roundoff_paise',0))
    if rounded:values.append(('Round off',i.get('roundoff_paise',0)))
    values.append(('GRAND TOTAL',i['total_paise']))
    def group_table(gs):
        heads=['Destination / mode','Bilties','NAG','Weight kg','Rate','Minimum / bilty','Amount (INR)'] if is_courier else ['Destination / mode','Bilties','NAG','Weight kg','Rate','Amount (INR)']
        widths=[.24,.09,.08,.13,.17,.14,.15] if is_courier else [.30,.10,.10,.15,.17,.18]
        rows=[[p(h,7,True) for h in heads]]
        for g in gs:
            row=[p(g['label'],7.5),p(g['count'],7.5,align=2),p(g['nag'],7.5,align=2),p(kg(g['grams']),7.5,align=2),p(g['rate_label'],7.5,align=2)]
            if is_courier:row.append(p(g['min_label'],7.5,align=2))
            row.append(p(cash(g['amount']),7.5,align=2));rows.append(row)
        return table(rows,[w*f for f in widths],True,2.5)
    def first_page(limit):
        s=[brand(w,label),Spacer(1,5),p('Invoice No: '+i['invoice_no']+'   |   Date: '+i['invoice_date'],12,True),Spacer(1,5)]
        gst=supplier.get('gstin','');pan=gst[2:12] if len(gst)==15 else '-'
        s.append(table([[p('SUPPLIER',8,True),p('BILL TO',8,True)],
            [[p(supplier.get('supplier'),9,True),p(supplier.get('address'),8),p('GSTIN: '+clean(gst),8),p('PAN: '+pan,8)],
             [p(party.get('name'),9,True),p(party.get('address'),8),p(party.get('city'),8),p('GSTIN: '+clean(party.get('gstin')),8)]]],[w/2,w/2],True,3))
        s.extend([Spacer(1,4),table([[p('Place of supply (state code)',8,True),p(i['place_of_supply'],8),p('SAC',8,True),p(supplier.get('service_code'),8)],
            [p('Delivery address',8,True),p(i['delivery_address'],8),p('GST liable GSTIN',8,True),p(i['liability_gstin'],8)],
            [p('Tax treatment',8,True),p(i['tax_mode'],8),p('GST rate (%)',8,True),p(str(i['rate_bps']/100),8)]],[w*.23,w*.32,w*.20,w*.25],padding=2.5),Spacer(1,6)])
        shown=groups[:limit]
        if limit<len(groups):
            rest=groups[limit:]
            shown=shown+[{'label':'Other locations (see detailed appendix)','count':sum(g['count'] for g in rest),'nag':sum(g['nag'] for g in rest),'grams':sum(g['grams'] for g in rest),'amount':sum(g['amount'] for g in rest),'rate_label':'Mixed','min_label':'Mixed'}]
        s.extend([p('Location-wise freight summary',9,True),Spacer(1,3),group_table(shown),Spacer(1,5)])
        s.append(table([[p(k,8.5,True),p(('INR '+f'{v//100:,}' if k=='GRAND TOTAL' and rounded and v%100==0 else cash(v)),8.5,k=='GRAND TOTAL',align=2)] for k,v in values],[w*.65,w*.35],padding=2.5))
        s.extend([Spacer(1,4),p('Amount in words: '+rupee_words(i['total_paise']),8.5,True)])
        if i['tax_mode']=='RCM':s.append(p('Reverse charge: recipient liable; no GST collected by supplier.',8,True))
        bank=[supplier.get('bank_account_name'),supplier.get('bank_name'),supplier.get('bank_account_no'),supplier.get('bank_ifsc')]
        s.extend([Spacer(1,6),p('BANK ACCOUNT DETAILS',9,True),Spacer(1,3)])
        if all(bank):
            ifsc=bank[3];ifsc=(ifsc[:5]+' (ZERO) '+ifsc[5:]) if len(ifsc)==11 and ifsc[4]=='0' else ifsc
            s.append(table([[p(k,8,True),p(v,8)] for k,v in zip(['Account holder','Bank name','Account number','IFSC'],[*bank[:3],ifsc])],[w*.30,w*.70],padding=2.5))
        else:s.append(table([[p('Bank details not configured for this invoice.',8)]],[w],padding=3))
        if i.get('terms'):s.extend([Spacer(1,4),p('Terms: '+i['terms'],7.5)])
        s.extend([Spacer(1,5),p('Supporting bilty details follow on next page.',7.5,color=GRAY),Spacer(1,9),p('For '+clean(supplier.get('supplier')),9,True,align=2),Spacer(1,8),p('Authorized signatory / Proprietor __________________',8,True,align=2)])
        return s
    # Keep the summary, grand total, bank and signature on the first A4 page.
    # Long location names/addresses shrink the number of displayed groups rather than clipping.
    limit=min(12,len(groups))
    while True:
        s=first_page(limit)
        height=sum(flow.wrap(w,10000)[1]+flow.getSpaceBefore()+flow.getSpaceAfter() for flow in s)
        if height<=740 or limit==0:break
        limit-=1
    if height>740:raise ValueError('Invoice first page exceeds layout limit; review unusually long legal details.')
    heads=['DATE','BILTY NO','FROM PARTY','TO PARTY','SOURCE / VEHICLE','DESTINATION / GOODS','NAG / KG','AMOUNT (INR)']
    fractions=[.10,.105,.16,.16,.14,.14,.075,.12]
    rows=[[p(h,7,True) for h in heads]]
    for x in items:
        bill_date=x.get('booked_on','')
        if re.fullmatch(r'\d{4}-\d{2}-\d{2}',bill_date):bill_date=bill_date[8:10]+'-'+bill_date[5:7]+'-'+bill_date[:4]
        rows.append([p(bill_date,7),[p(x['bilty_no'],7,True),p(x['payment_mode'],6.5)],p(x['consignor'],7),p(x['consignee'],7),[p(x['origin'],7),p(x['vehicle'],6.5)],[p(x['destination'],7),p(x['goods'],6.5)],[p(x['nag'],7),p(kg(x['weight_grams']),7)],p(cash(x['amount_paise']),7,align=2)])
    rows.append([p('TOTAL',8,True),p(len(items),8,True),p('',7),p('',7),p('',7),p('',7),[p(sum(x['nag'] for x in items),7,True),p(kg(sum(x['weight_grams'] for x in items)),7,True)],p(cash(i['base_paise']),8,True,align=2)])
    support=table(rows,[w*f for f in fractions],True,2.5)
    support.setStyle(TableStyle([('BACKGROUND',(0,-1),(-1,-1),PAPER)]))
    s.extend([PageBreak(),brand(w,'BILTY-WISE SUPPORTING DETAILS'),Spacer(1,5),p('Invoice '+i['invoice_no']+'  |  '+i['invoice_date'],10,True),Spacer(1,5),support])
    if limit<len(groups):
        s.extend([PageBreak(),brand(w,'FULL LOCATION-WISE APPENDIX'),Spacer(1,5),p('Invoice '+i['invoice_no']+'  |  '+i['invoice_date'],10,True),Spacer(1,6),group_table(groups)])
    return s
def salary_story(d,w):
    x=d['slip']
    s=[brand(w,'SALARY SLIP'),Spacer(1,8)]
    s.append(table([[p('Employee ID',9,True),p(x['employee_id']),p('Salary month',9,True),p(x['month'])],
        [p('Name',9,True),p(x['name']),p('Branch',9,True),p(x['branch'])],
        [p('Designation',9,True),p(x['designation']),p('Slip ID',9,True),p(x['id'])],
        [p('Working days (excl. Sundays)' if 'working_days' in x else 'Calendar days',9,True),p(x.get('working_days',x['calendar_days'])),p('Paid days',9,True),p(str(x['paid_days'])+(' / Fixed salary' if x.get('salary_mode')=='fixed' else ''))]],[w*.22,w*.28,w*.22,w*.28],padding=5))
    s.append(Spacer(1,12))
    items=[('Monthly basic (before pro-rata)',x['monthly_basic']),('Monthly allowance (before pro-rata)',x['monthly_allowance']),('Earned basic',x['basic']),('Earned allowance',x['allowance']),('Bonus / additional earnings',x['bonus']),('Gross salary',x['gross']),('Other deductions',x['deduction']),('Advance installment',x['advance_recovery']),('Net salary',x['net'])]
    if x.get('loan_recovery'):items.insert(-1,('Historical loan recovery',x['loan_recovery']))
    s.append(table([[p('Description',10,True),p('Amount (INR)',10,True)]]+[[p(k,9,k in ('Gross salary','Net salary')),p(cash(v),9,k in ('Gross salary','Net salary'))] for k,v in items],[w*.66,w*.34],True,4))
    if 'advance_balance' in x:
        a=x['advance_balance']
        s.append(Spacer(1,8))
        s.append(p('Advance balance as at salary month end (INR)',10,True))
        rows=[[p('Balance details',8,True),p('Advance',8,True)]]
        for label,key in [('Opening balance','opening'),('New advance','issued'),('Direct part repayments','direct'),('Advance installment deducted from salary','payroll'),('Pending advance balance','pending')]:
            rows.append([p(label,9,key=='pending'),p(cash(a[key]),9,key=='pending')])
        s.append(table(rows,[w*.66,w*.34],True,4))
        if x.get('loan_balance') and any(x['loan_balance'].values()):
            s.append(p('Historical loan balance at finalization: '+cash(x['loan_balance']['pending']),8))
        s.append(p('Fuel recorded this month: '+cash(x['fuel_total'])+' | Recoverable fuel included in advance: '+cash(x['fuel_advance']),8))
    else:
        s.append(p('Historical salary slip: pending balances were not captured at finalization.',8))
    if 'delivery_fuel_total' in x:
        s.append(Spacer(1,8))
        s.append(p('Delivery staff fuel expense (company reimbursement, not advance)',10,True))
        delivery=[('Delivery fuel expense total',x['delivery_fuel_total']),('Already paid separately',x['delivery_fuel_paid']),('Reimbursement payable with salary',x['delivery_fuel_payable']),('Total payment (net salary + reimbursement)',x['total_payment'])]
        s.append(table([[p(k,9,k.startswith('Total payment')),p(cash(v),9,k.startswith('Total payment'))] for k,v in delivery],[w*.66,w*.34],padding=3))
    s.extend([Spacer(1,10),p('Deduction note: '+clean(x['deduction_reason'])),p('Payment: '+('Recorded paid · '+clean(x['payment_ref']) if x.get('paid_at') else 'Not yet recorded')),Spacer(1,20),p('Authorized signature __________________      Employee acknowledgment __________________')])
    return s
def report_story(d,w):
    s=[brand(w,d['title'].upper()),Spacer(1,8),p('Branch: '+d['branch']+' | '+d['from']+' to '+d['to'],10,True),p(d['note'],8),Spacer(1,8)]
    cols=d['columns']
    weights=[1.9 if c['type']=='text' else 1 for c in cols]
    widths=[w*f/sum(weights) for f in weights]
    def formatted(v,kind):
        if v is None:return '-'
        return cash(v) if kind=='money' else kg(v) if kind=='kg' else str(v)
    rows=[[p(c['label'],8,True) for c in cols]]
    for r in d['rows']:
        rows.append([p(formatted(r.get(c['key']),c['type']),8) for c in cols])
    if not d['rows']:s.append(p('No matching records.'))
    else:s.append(table(rows,widths,True,3))
    return s
def render(payload):
    kind=payload['kind'];fmt=payload.get('format','a4');thermal=fmt in ('thermal','thermal58','thermal80')
    if kind in ('manifest','report'):size=landscape(A4);margin=12*mm
    elif thermal:size=((58 if fmt=='thermal58' else 80)*mm,250*mm);margin=3*mm
    elif fmt=='a5':size=A5;margin=7*mm
    elif fmt=='a4':size=A4;margin=10*mm
    else:raise ValueError('Invalid print format.')
    # Platypus Frame has 6pt internal left and right padding.
    w=size[0]-2*margin-12
    story=manifest_story(payload['data'],w) if kind=='manifest' else invoice_story(payload['data'],w) if kind=='invoice' else salary_story(payload['data'],w) if kind=='salary' else report_story(payload['data'],w) if kind=='report' else bilty_story(payload['data'],w,thermal,fmt=='a5')
    if thermal:
        # Thermal PDF height is measured dynamically for the content; no fixed-length clipping.
        heights=sum(flow.wrap(w,100000)[1]+flow.getSpaceBefore()+flow.getSpaceAfter() for flow in story)
        size=(size[0],max(140*mm,heights+margin*2+30))
    out=io.BytesIO()
    doc=SimpleDocTemplate(out,pagesize=size,leftMargin=margin,rightMargin=margin,topMargin=margin,bottomMargin=margin+8,title='TimeX Logistics '+kind,author='TimeX Logistics')
    def footer(c,d):
        c.setStrokeColor(LINE);c.line(margin,margin+3,size[0]-margin,margin+3);c.setFont('Helvetica',7);c.setFillColor(GRAY);c.drawString(margin,margin-5,'TimeX Logistics');c.drawRightString(size[0]-margin,margin-5,str(d.page))
    doc.build(story,onFirstPage=footer,onLaterPages=footer)
    return out.getvalue()
if __name__=='__main__':
    try:sys.stdout.buffer.write(render(json.load(sys.stdin)))
    except ValueError as e:sys.stderr.write('PRINT_VALIDATION: '+str(e));sys.exit(2)
    except Exception:sys.stderr.write('PDF generation failed.');sys.exit(1)
