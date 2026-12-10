import iconUrl from '@/assets/icon.svg';

export function Header({ title }: { title: string }) {
  return (
    <header className="flex items-center gap-2 border-b border-neutral-200 px-4 py-3 dark:border-neutral-800">
      <img src={iconUrl} alt="" className="size-6 rounded" />
      <h1 className="text-base font-semibold">{title}</h1>
    </header>
  );
}
