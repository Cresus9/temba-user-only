import { useEffect, useMemo, useState } from 'react';
import { ArrowClockwise } from '@phosphor-icons/react';
import { Link } from 'react-router-dom';
import CategoryList from '../components/categories/CategoryList';
import { Crumbs, DirectoryPage, EmptyBlock, SearchField } from '../components/directory/DirectoryUi';
import PageSEO from '../components/SEO/PageSEO';
import { categoryPublicPath } from '../data/categoryLandings';
import { useCategoryStore } from '../stores/categoryStore';
import { EventCategory } from '../types/event';

export default function Categories() {
  const { categories, loading, error, fetchCategories } = useCategoryStore();
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubcategory, setSelectedSubcategory] = useState<string | null>(null);
  const [filteredCategories, setFilteredCategories] = useState<EventCategory[]>([]);

  useEffect(() => {
    fetchCategories();
    // Store action is stable; run once on mount, same as before this restyle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let filtered = categories;

    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(category =>
        category.name.toLowerCase().includes(query) ||
        category.description?.toLowerCase().includes(query) ||
        category.subcategories?.some(sub => sub.toLowerCase().includes(query))
      );
    }

    if (selectedSubcategory) {
      filtered = filtered.filter(category =>
        category.subcategories?.includes(selectedSubcategory)
      );
    }

    setFilteredCategories(filtered);
  }, [categories, searchQuery, selectedSubcategory]);

  const allSubcategories = useMemo(
    () =>
      categories
        .flatMap(category => category.subcategories || [])
        .filter((sub, index, array) => array.indexOf(sub) === index)
        .sort(),
    [categories]
  );

  const hasFilters = !!(searchQuery || selectedSubcategory);
  const resultCount = filteredCategories.length;

  const collectionSchema = useMemo(() => ({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: 'Catégories d’événements',
    url: 'https://tembas.com/categories',
    description:
      'Parcourez les catégories d’événements sur Temba pour trouver concerts, festivals, spectacles et activités au Burkina Faso.',
    hasPart: categories.map((category) => ({
      '@type': 'CollectionPage',
      name: category.name,
      url: `https://tembas.com${categoryPublicPath(category)}`,
      description: category.description || undefined,
    })),
  }), [categories]);

  const breadcrumbSchema = useMemo(() => ({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Accueil', item: 'https://tembas.com/' },
      { '@type': 'ListItem', position: 2, name: 'Catégories', item: 'https://tembas.com/categories' },
    ],
  }), []);

  const structuredData = useMemo(() => {
    const data = [];
    if (breadcrumbSchema) data.push(breadcrumbSchema);
    if (collectionSchema) data.push(collectionSchema);
    return data.length ? data : undefined;
  }, [breadcrumbSchema, collectionSchema]);

  const seo = (
    <PageSEO
      title="Catégories d’événements"
      description="Retrouvez toutes les catégories d’événements disponibles sur Temba : concerts, festivals, clubs, conférences et plus encore au Burkina Faso."
      canonicalUrl="https://tembas.com/categories"
      ogImage="https://tembas.com/temba-app.png"
      keywords={[
        'catégories événements Burkina Faso',
        'sorties Ouagadougou',
        'concerts par catégorie',
        'festivals Burkina',
        'agenda culturel FCFA',
      ]}
      structuredData={structuredData}
    />
  );

  const clearFilters = () => {
    setSearchQuery('');
    setSelectedSubcategory(null);
  };

  if (loading) {
    return (
      <DirectoryPage>
        {seo}
        <div className="flex justify-center py-20">
          <div className="h-8 w-8 animate-spin rounded-full border border-ink/20 border-t-ink" />
        </div>
      </DirectoryPage>
    );
  }

  if (error) {
    return (
      <DirectoryPage>
        {seo}
        <Crumbs items={[{ label: 'Accueil', to: '/' }, { label: 'Catégories' }]} />
        <div className="pt-8">
          <EmptyBlock
            title="Les catégories ne se sont pas chargées"
            text={error}
            action={
              <button
                type="button"
                onClick={fetchCategories}
                className="inline-flex h-12 items-center gap-2 rounded-lg bg-brand px-4 text-[15px] font-semibold text-white"
              >
                <ArrowClockwise size={18} />
                Réessayer
              </button>
            }
          />
        </div>
      </DirectoryPage>
    );
  }

  return (
    <DirectoryPage>
      {seo}
      <Crumbs items={[{ label: 'Accueil', to: '/' }, { label: 'Catégories' }]} />
      <Link to="/" className="mt-6 inline-flex items-center text-[14px] font-medium text-ink-3 md:hidden">
        Accueil
      </Link>

      <section className="flex flex-col py-8 md:flex-row md:items-end md:justify-between md:gap-12 md:py-16">
        <div>
          <h1 className="!text-[32px] !font-semibold !leading-10 md:!text-[48px] md:!leading-[56px]">Catégories</h1>
          <p className="mt-2 max-w-xl text-[16px] leading-6 text-ink-2 md:mt-4 md:text-[18px] md:leading-7">
            Concerts, festivals, cinéma, sport et le reste de l’agenda Temba. Choisissez une catégorie pour voir les dates à venir.
          </p>
        </div>
        <SearchField value={searchQuery} onChange={setSearchQuery} placeholder="Rechercher une catégorie" />
      </section>

      {allSubcategories.length > 0 ? (
        <div className="-mr-5 overflow-x-auto md:mr-0">
          <div className="flex w-max gap-6 border-b border-line pr-5 md:w-auto md:flex-wrap md:gap-x-8">
            <button
              type="button"
              onClick={() => setSelectedSubcategory(null)}
              className={`flex h-12 items-center gap-2 whitespace-nowrap text-[15px] font-medium md:text-[16px] ${!selectedSubcategory ? 'text-ink shadow-[inset_0_-2px_0_var(--ink)]' : 'text-ink-3'}`}
            >
              Toutes
              <span className={!selectedSubcategory ? 'text-ink-3' : 'text-ink-4'}>{categories.length}</span>
            </button>
            {allSubcategories.map((sub) => {
              const active = selectedSubcategory === sub;
              return (
                <button
                  key={sub}
                  type="button"
                  onClick={() => setSelectedSubcategory(active ? null : sub)}
                  className={`flex h-12 items-center whitespace-nowrap text-[15px] font-medium md:text-[16px] ${active ? 'text-ink shadow-[inset_0_-2px_0_var(--ink)]' : 'text-ink-3'}`}
                >
                  {sub}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {hasFilters ? (
        <div className="mt-6 flex flex-wrap items-center gap-3 text-[15px] text-ink-3">
          <span>{resultCount} résultat{resultCount !== 1 ? 's' : ''}</span>
          <button type="button" onClick={clearFilters} className="font-medium text-brand">
            Effacer
          </button>
        </div>
      ) : null}

      <div className="pt-8 md:pt-10">
        {filteredCategories.length > 0 ? (
          <CategoryList categories={filteredCategories} />
        ) : (
          <EmptyBlock
            title="Aucune catégorie trouvée"
            text={
              hasFilters
                ? 'Aucun nom ne correspond à votre recherche. Effacez les filtres pour revoir toutes les catégories.'
                : 'Le catalogue est temporairement vide. Revenez dans un instant.'
            }
            action={
              hasFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex h-12 items-center rounded-lg bg-brand px-4 text-[15px] font-semibold text-white"
                >
                  Effacer les filtres
                </button>
              ) : undefined
            }
          />
        )}
      </div>
    </DirectoryPage>
  );
}
