import { statusName, statusTagType, TagType } from '../utils/format';

const clsFor = (t: TagType) => (t === 'default' ? 'tag' : `tag tag-${t}`);

const StatusTag = ({ status, refundSettled }: { status: number; refundSettled?: number }) => (
  <span className={clsFor(statusTagType(status, refundSettled))}>{statusName(status, refundSettled)}</span>
);

export default StatusTag;
