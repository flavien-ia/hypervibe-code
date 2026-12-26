// deploy-section.mjs - The "Deploy" section of the CLAUDE.md a project receives, the way THIS
// project goes online.
//
// Where the host builds the site from this machine (a host module that declares `selfBuild`), a
// push publishes nothing. The CLAUDE.md said "git push deploys" on every host, and a later session
// could push in the belief it was publishing (3.5.0 beta, 30/11/2026). publish.mjs is the one
// place that knows how a project goes online; this text only points at it.
//
// An organisation's project (`organisation`, the collaborator's /bootstrap, decision of the author
// of 01/12/2026) says its own two ways: from the collaborator's computer, with the project's
// publishing key the administrator serves; or through the repository's automations, a branch to a
// preview and `main` to production for whoever may publish. A person's text does not move.
//
//   deploySection({ displayName, selfBuilds, organisation }) -> string (French, like the rest of the CLAUDE.md)

export function deploySection({ displayName, selfBuilds, organisation = false }) {
  if (selfBuilds && organisation) {
    return [
      `Un \`git push\` ne met rien en ligne chez ${displayName} : le site est construit chez l'hébergeur à partir de cet ordinateur, avec la clé de publication du projet que l'administrateur de l'organisation range dans l'espace du projet (\`/pull-project-secrets\` la fait descendre ; sans elle, la publication répond « geste de l'administrateur »).`,
      "Pour publier, passer par le script `scripts/host/publish.mjs` du plugin : `--check` dit comment le projet se met en ligne, et sans option il déploie le commit en cours (jamais les fichiers non commités), avec l'accord demandé avant la production.",
      "Ne jamais déployer à la main avec l'outil de l'hébergeur, ni avec une autre clé que celle du projet.",
    ].join(" ");
  }
  if (organisation) {
    return `\`git push\` d'une branche de travail met en ligne une prévisualisation chez ${displayName}, par l'automatisme du dépôt ; \`main\` part en production, et seulement pour qui peut publier. Ne jamais déployer à la main : ce poste ne détient aucune clé de l'hébergement.`;
  }
  if (selfBuilds) {
    return [
      `Un \`git push\` ne met rien en ligne chez ${displayName} : le site est construit chez l'hébergeur à partir de cet ordinateur.`,
      "Pour publier, passer par le script `scripts/host/publish.mjs` du plugin Hypervibe : `--check` dit comment le projet se met en ligne, et sans option il déploie le commit en cours (jamais les fichiers non commités), avec l'accord demandé avant la production.",
      "Ne jamais déployer à la main avec l'outil de l'hébergeur.",
    ].join(" ");
  }
  return `\`git push\` déclenche le déploiement automatique chez ${displayName}. Ne jamais déployer à la main avec l'outil de l'hébergeur.`;
}
