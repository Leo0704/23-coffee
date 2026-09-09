import { statusName, statusTagType, TagType } from '../utils/format';

const clsFor = (t: TagType) => (t === 'default' ? 'tag' : `tag tag-${t}`);

const StatusTag = ({ status }: { status: number }) => (
  <span className={clsFor(statusTagType(status))}>{statusName(status)}</span>
);

export default StatusTag;
