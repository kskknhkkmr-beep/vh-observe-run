// 出走表・発走時刻の解析器。実物の応答（標本）がないと書けないため、取得元の利用許諾の確認と
// オーナーの GO のあとに実装する。null の間は、実取得を有効にしても通信しない（SOURCE_UNSET）。
export const parsers = { roster: null, postTime: null };
