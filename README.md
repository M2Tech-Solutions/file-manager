# File Manager

Un gestionnaire de fichiers façon Windows 11, dans un onglet du tableau de bord open-bot.

A Windows-11-style file manager for the open-bot dashboard, over this desktop's workspace.

## Ce qu'il fait

- **Naviguer** — volet d'accès rapide, barre d'adresse avec fil d'Ariane, boutons Précédent / Suivant / Dossier parent, filtre de recherche par nom, affichage icônes ou détaillé.
- **Organiser** — couper / copier / coller (Ctrl+X/C/V), renommer (F2), supprimer avec confirmation, glisser-déposer pour déplacer (Ctrl pour copier), nouveau dossier.
- **Importer** — bouton Importer ou glisser-déposer de fichiers depuis l'OS dans la fenêtre.
- **Télécharger** — un fichier sélectionné s'enregistre sur l'ordinateur.
- **Aperçu par extension** — double-clic ouvre une fenêtre d'aperçu selon le type : images, vidéos, audio, PDF et texte/code sont affichés ; les autres types proposent le téléchargement.
- **Échanger avec les autres apps** — un fichier ouvert depuis une autre app (Médias, chat, plugins) s'ouvre dans cet aperçu selon son extension (« Ouvrir dans Fichiers »), et le bouton **Partager** envoie une copie du fichier sélectionné vers une app qui visualise le même type d'extension.
- **Ouvrir avec, façon Windows 11** — clic droit → **Ouvrir avec ›** pour choisir l'application (« Visualisateur intégré », puis les apps compatibles) ou **Choisir une autre application…** ; la fenêtre de choix propose **Toujours** (application par défaut pour l'extension) ou **Une seule fois**. Les associations par extension sont enregistrées dans la base synchronisée du plugin : elles suivent sur chaque appareil où open-bot est utilisé, et le double-clic ouvre toujours avec l'application par défaut.

## Sécurité

Toutes les opérations sont confinées au dossier racine configuré
(`/home/agent/workspace` par défaut, réglable sur l'onglet Plugins) : le
serveur revalide chaque chemin contre ce dossier et refuse tout chemin qui
en sortirait, y compris via des liens symboliques. Aucune clé d'API, aucune
donnée personnelle : tout reste sur ce bureau.

## Configuration

Un seul réglage : `root`, le dossier racine exploré (voir CONFIG.md).
L'interface suit la langue du tableau de bord (français ou anglais).
Une visite guidée bilingue se propose à la première ouverture.
