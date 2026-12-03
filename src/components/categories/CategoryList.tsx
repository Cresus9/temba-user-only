import CategoryCard from './CategoryCard';
import type { EventCategory } from '../../types/event';

export default function CategoryList({ categories }: { categories: EventCategory[] }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:gap-6 xl:grid-cols-4">
      {categories.map((category) => (
        <CategoryCard key={category.id} category={category} />
      ))}
    </div>
  );
}
