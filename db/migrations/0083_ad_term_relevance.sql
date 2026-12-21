-- =====================================================================
-- 検索語句の関連性の仕分け（広告運用 追加設計書 4章：関連性での除外。仕様書 F14）
--   ・クリック3回以上・注文0件の検索語句を、シリーズの商品情報と一緒に Claude に渡し、「関係ない／判断できない／関係ある」に仕分けさせる
--   ・仕分けは覚えておき、同じシリーズの同じ語句はもう送らない。「関係ない」だけを、理由つきで除外の案にする（承認して反映）
--   ・自社のブランド名・シリーズ名・PC を表す言葉を含む語句は、プログラムが「関係ない」にしない
--   ・検索語句は Amazon がまとめた言葉で、購入者の情報は入らない
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_term_relevance (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  series_key     text NOT NULL CHECK (series_key ~ '^(series|sku):[0-9]{1,18}$'),
  term_norm      text NOT NULL CHECK (length(term_norm) BETWEEN 1 AND 300),
  verdict        text NOT NULL CHECK (verdict IN ('unrelated', 'unsure', 'related')),
  reason         text NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
  ai_call_id     bigint REFERENCES core.ai_calls(id),
  classified_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (series_key, term_norm)
);

GRANT SELECT, INSERT ON core.ad_term_relevance TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_term_relevance_id_seq TO zb_app;
GRANT SELECT ON core.ad_term_relevance TO zb_auditor;

COMMIT;
