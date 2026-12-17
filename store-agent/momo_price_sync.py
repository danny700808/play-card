"""MOMO v0.11.4 SKU price API, executed only by the store IP agent."""
from datetime import datetime, timezone, timedelta
from decimal import Decimal, InvalidOperation

QUERY = 'https://api3p.momo.com.tw/VendorApi/GoodsQueryByMethod'
MODIFY = 'https://api3p.momo.com.tw/VendorApi/GoodsdtPriceModify'


def positive_integer(value):
    try:
        number = Decimal(str(value).strip())
    except InvalidOperation:
        raise ValueError('MOMO 價格必須是正整數') from None
    if not number.is_finite() or not 0 < number <= 9007199254740991 or number != number.to_integral_value():
        raise ValueError('MOMO 價格必須是正整數')
    return int(number)


def sku_code(value):
    code = str(value or '').strip()
    return code.zfill(5) if code else ''


def query_item(post, token, goods, variant, now, sku):
    data = post(QUERY, token, {
        'queryMethod': 'All', 'saleStatus': 'All', 'pageIndex': 1, 'maxPerPage': 100,
        'applyDate': now.strftime('%Y-%m-%d %H:%M:%S'),
        'listGoods': [{'goodsCode': goods, 'listGoodsdtCode': [variant]}]
    })
    if data.get('success') is False or data.get('errorMessage'):
        raise RuntimeError(data.get('errorMessage') or 'MOMO 價格查詢失敗')
    matches = [dt for row in data.get('result', []) if str(row.get('goodsCode')) == goods
               and row.get('success') is not False for dt in row.get('listGoodsdt', [])
               if sku_code(dt.get('goodsdtCode')) == sku_code(variant)]
    if len(matches) != 1:
        raise RuntimeError('MOMO 未回傳唯一商品規格，未能確認價格')
    if str(matches[0].get('entpGoodsNo') or '').strip() != sku:
        raise RuntimeError('MOMO 規格的原廠編號與中央 SKU 不符，未能確認售價')
    return matches[0]


def evidence(goods, variant, actual, expected, now):
    return {
        'actualPrice': actual, 'expectedPrice': expected,
        'listingId': goods, 'variantId': sku_code(variant),
        'status': 'verified' if actual == expected else 'mismatch',
        'checkedAt': now.astimezone(timezone.utc).isoformat().replace('+00:00', 'Z'), 'source': 'MOMO API'
    }


def sync_targets(config, targets, logger, inventory_source, clock=None):
    output = {'targets': len(targets), 'success': 0, 'errors': 0, 'items': []}
    cfg = config.get('momo') or {}
    post = inventory_source.momo_post
    clock = clock or (lambda: datetime.now(timezone(timedelta(hours=8))))
    catalog = None
    for target in targets:
        item = {k: target.get(k) for k in ('productId', 'sku', 'targetPrice')}
        item['platform'] = 'MOMO'
        try:
            sku = str(target.get('sku') or '').strip()
            if not sku or not str(target.get('productId') or '').strip():
                raise ValueError('缺少 MOMO 商品編號或 SKU')
            price = item['targetPrice'] = positive_integer(target.get('targetPrice'))
            token = cfg.get('momo_token')
            if not token:
                raise RuntimeError('MOMO TOKEN 尚未設定')
            mapping = target.get('platformMappings') or {}
            goods = str(mapping.get('goodsCode') or '').strip()
            variant = str(mapping.get('goodsdtCode') or '').strip()
            if not goods or not variant:
                if catalog is None:
                    catalog = inventory_source.momo_query_all(cfg)
                matches = [r for r in catalog if str(r.get('entpGoodsNo') or '').strip() == sku]
                if len(matches) != 1:
                    raise RuntimeError('MOMO SKU 配對不唯一或找不到商品，未送出改價')
                found_goods = str(matches[0].get('goodsCode') or '').strip()
                found_variant = str(matches[0].get('goodsdtCode') or '').strip()
                if not found_goods or not found_variant or (goods and goods != found_goods) or (
                        variant and sku_code(variant) != sku_code(found_variant)):
                    raise RuntimeError('MOMO 商品或規格編號不符，未送出改價')
                goods, variant = found_goods, found_variant
            now = clock()
            current = query_item(post, token, goods, variant, now, sku)
            actual = positive_integer(current.get('salePrice'))
            item['evidence'] = evidence(goods, variant, actual, price, now)
            if actual == price:
                item.update(status='same', message='MOMO 目前售價已相同')
            else:
                # 售價相同時不需市價。異價只能沿用平台本規格已確認的市價。
                if not str(current.get('custPrice') or '').strip():
                    raise RuntimeError('MOMO 市價空白，需先指定市價處理方式，未送出改價')
                market = positive_integer(current.get('custPrice'))
                # 送出後不能用先前讀到的舊價表示新結果。
                del item['evidence']
                response = post(MODIFY, token, {'listItem': [{
                    'goodsCode': goods, 'goodsdtCode': variant, 'salePrice': price,
                    'custPrice': market, 'applyDate': now.strftime('%Y-%m-%d')
                }]})
                results = [r for r in response.get('listItem', []) if str(r.get('goodsCode')) == goods
                           and sku_code(r.get('goodsdtCode')) == sku_code(variant)]
                if response.get('success') is False or response.get('errorMessage'):
                    raise RuntimeError(response.get('errorMessage') or 'MOMO 整體改價請求失敗')
                if len(results) != 1 or results[0].get('success') is not True:
                    raise RuntimeError((results[0].get('errorMessage') if results else '') or 'MOMO 未回傳此規格改價成功')
                checked_at = clock()
                verified = query_item(post, token, goods, variant, checked_at, sku)
                actual = positive_integer(verified.get('salePrice'))
                item['evidence'] = evidence(goods, variant, actual, price, checked_at)
                if actual != price:
                    raise RuntimeError('MOMO 已受理改價，但查詢尚未確認新售價，請重新同步查驗')
                if verified.get('custPrice') not in (None, '') and positive_integer(verified['custPrice']) != market:
                    raise RuntimeError('MOMO 查驗售價一致，但回傳市價與原值不同，請檢查')
                item.update(status='success', message=f'MOMO 售價已查驗為 {price}，送出時沿用原市價 {market}')
            output['success'] += 1
        except Exception as exc:
            item.update(status='error', message=str(exc)[:700])
            output['errors'] += 1
        output['items'].append(item)
        logger.write(f"MOMO 改價 {item.get('sku')}：{item['status']}｜{item['message']}")
    return output
